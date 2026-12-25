#include "flash_lq_model.hpp"
#include "flash_model.hpp"

#include <cstdint>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace otc::upscale {
namespace {

constexpr std::size_t kUhdHeight = 2176U;
constexpr std::size_t kUhdWidth = 3840U;

void add(FlashPorts& ports, const char* name, ov::Shape shape) {
  if (!ports.emplace(name, std::make_pair(ov::element::bf16, std::move(shape))).second)
    throw std::runtime_error("FlashVSR+ LQ: duplicate contract port");
}

const char* friendlyNameForRole(FlashLqRole role) {
  switch (role) {
    case FlashLqRole::startup: return "plus_lq_projection_bf16_startup";
    case FlashLqRole::prefix: return "plus_lq_projection_bf16_steady_stage1";
    case FlashLqRole::suffix: return "plus_lq_projection_bf16_steady_stage2";
  }
  throw std::invalid_argument("FlashVSR+ LQ role differs");
}

void buildContract(FlashLqRole role, std::size_t height, std::size_t width,
                   FlashPorts& inputs, FlashPorts& outputs) {
  if (!(height && width && height <= 3840U && width <= 3840U &&
        height % 128U == 0U && width % 128U == 0U &&
        height * width <= kUhdHeight * kUhdWidth))
    throw std::invalid_argument("FlashVSR+ LQ: working geometry is not admitted");
  const auto h = height / 16U;
  const auto w = width / 16U;
  const ov::Shape cache1{1, 768, 2, h, w};
  const ov::Shape cache2{1, 2048, 2, h, w};
  switch (role) {
    case FlashLqRole::startup:
    case FlashLqRole::prefix:
      add(inputs, "video", {1, 3, role == FlashLqRole::startup ? 1U : 4U, height, width});
      // Portable IR needs distinct names for old and next cache tensors;
      // otherwise the IR reader silently uniquifies the input name.
      if (role == FlashLqRole::prefix) add(inputs, "old_cache1", cache1);
      add(inputs, "weight__conv1_bias", {2048});
      add(inputs, "weight__conv1_weight", {2048, 768, 4, 3, 3});
      add(inputs, "weight__norm1_weight", {2048, 1, 1, 1});
      add(outputs, "cache1", cache1);
      add(outputs, "cache2", cache2);
      break;
    case FlashLqRole::suffix:
      add(inputs, "old_cache2", cache2);
      add(inputs, "current_cache2", cache2);
      add(inputs, "weight__conv2_bias", {3072});
      add(inputs, "weight__conv2_weight", {3072, 2048, 4, 3, 3});
      add(inputs, "weight__linear_layers_0_bias", {1536});
      add(inputs, "weight__linear_layers_0_weight", {1536, 3072});
      add(inputs, "weight__norm2_weight", {3072, 1, 1, 1});
      add(outputs, "projected", {1, h * w, 1536});
      break;
    default:
      throw std::invalid_argument("FlashVSR+ LQ role differs");
  }
}

void requireCanonicalGeometry(const FlashGeometry& geometry) {
  const auto canonical = makeFlashGeometry(geometry.visibleHeight, geometry.visibleWidth);
  if (geometry.workingHeight != canonical.workingHeight ||
      geometry.workingWidth != canonical.workingWidth ||
      geometry.tokenHeight != canonical.tokenHeight ||
      geometry.tokenWidth != canonical.tokenWidth ||
      geometry.latentHeight != canonical.latentHeight ||
      geometry.latentWidth != canonical.latentWidth ||
      geometry.spatialTokens != canonical.spatialTokens ||
      geometry.spatialWindows != canonical.spatialWindows)
    throw std::invalid_argument("FlashVSR+ LQ: geometry is not canonical");
}

std::vector<FlashConstantEdit> buildEdits(FlashLqRole role,
                                          std::size_t targetHeight,
                                          std::size_t targetWidth) {
  const auto sh = static_cast<std::int64_t>(kUhdHeight / 16U);
  const auto sw = static_cast<std::int64_t>(kUhdWidth / 16U);
  const auto th = static_cast<std::int64_t>(targetHeight / 16U);
  const auto tw = static_cast<std::int64_t>(targetWidth / 16U);
  switch (role) {
    case FlashLqRole::startup:
      return {
          {"Constant_10", "Reshape", 1U, {1, 3, 4, sh, 16, sw, 16}, {1, 3, 4, th, 16, tw, 16}},
          {"Constant_16", "Reshape", 1U, {1, 768, 4, sh, sw}, {1, 768, 4, th, tw}},
          {"Constant_21", "StridedSlice", 2U, {1, 768, 4, sh, sw}, {1, 768, 4, th, tw}}};
    case FlashLqRole::prefix:
      return {
          {"Constant_67", "Reshape", 1U, {1, 3, 4, sh, 16, sw, 16}, {1, 3, 4, th, 16, tw, 16}},
          {"Constant_73", "Reshape", 1U, {1, 768, 4, sh, sw}, {1, 768, 4, th, tw}},
          {"Constant_78", "StridedSlice", 2U, {1, 768, 4, sh, sw}, {1, 768, 4, th, tw}}};
    case FlashLqRole::suffix:
      return {{"Constant_150", "Reshape", 1U, {1, sh * sw, 3072}, {1, th * tw, 3072}}};
  }
  throw std::invalid_argument("FlashVSR+ LQ role differs");
}

}  // namespace

void validateFlashLqModel(const ov::Model& model, FlashLqRole role,
                          std::size_t height, std::size_t width) {
  const auto* expectedName = friendlyNameForRole(role);
  FlashPorts inputs, outputs;
  buildContract(role, height, width, inputs, outputs);
  validateFlashStructuralModel(model, inputs, outputs);
  if (model.get_friendly_name() != expectedName)
    throw std::runtime_error("FlashVSR+ LQ: model friendly name differs");
}

void prepareFlashLqModel(ov::Model& model, FlashLqRole role,
                         const FlashGeometry& geometry) {
  requireCanonicalGeometry(geometry);
  const auto* expectedName = friendlyNameForRole(role);
  if (model.get_friendly_name() != expectedName)
    throw std::runtime_error("FlashVSR+ LQ: model friendly name differs");
  FlashPorts sourceInputs, sourceOutputs, targetInputs, targetOutputs;
  buildContract(role, kUhdHeight, kUhdWidth, sourceInputs, sourceOutputs);
  buildContract(role, geometry.workingHeight, geometry.workingWidth, targetInputs, targetOutputs);
  applyFlashSpatialEdits(model, sourceInputs, sourceOutputs, targetInputs, targetOutputs,
                         buildEdits(role, geometry.workingHeight, geometry.workingWidth));
  if (model.get_friendly_name() != expectedName)
    throw std::runtime_error("FlashVSR+ LQ: model friendly name differs");
}

}  // namespace otc::upscale
