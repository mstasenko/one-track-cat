#include "flash_edges_model.hpp"
#include "flash_model.hpp"

#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace otc::upscale {
namespace {

constexpr std::size_t kUhdHeight = 2176;
constexpr std::size_t kUhdWidth = 3840;
constexpr std::size_t kFrames = 4;
constexpr std::size_t kChannels = 1536;
constexpr std::size_t kEmbedding = 256;
constexpr const char* kGeometryName = "plus_f4_3840x2176";

void require(bool condition, const std::string& message) {
  if (!condition) throw std::runtime_error("FlashVSR+ edges: " + message);
}

void add(FlashPorts& ports, const char* name, ov::Shape shape) {
  require(ports.emplace(name, std::make_pair(ov::element::bf16, std::move(shape))).second,
          "duplicate contract port");
}

void validateWorkingGeometry(std::size_t height, std::size_t width) {
  require(height && width && height <= 3840U && width <= 3840U &&
              height % 128U == 0U && width % 128U == 0U &&
              height * width <= kUhdHeight * kUhdWidth,
          "working geometry is not admitted");
}

void requireCanonicalGeometry(const FlashGeometry& geometry) {
  const auto canonical = makeFlashGeometry(geometry.visibleHeight, geometry.visibleWidth);
  require(geometry.workingHeight == canonical.workingHeight &&
              geometry.workingWidth == canonical.workingWidth &&
              geometry.tokenHeight == canonical.tokenHeight &&
              geometry.tokenWidth == canonical.tokenWidth &&
              geometry.latentHeight == canonical.latentHeight &&
              geometry.latentWidth == canonical.latentWidth &&
              geometry.spatialTokens == canonical.spatialTokens &&
              geometry.spatialWindows == canonical.spatialWindows,
          "geometry is not canonical");
}

std::string friendlyNameForRole(FlashEdgesRole role) {
  switch (role) {
    case FlashEdgesRole::prefix:
      return std::string("flashvsr_plus_") + kGeometryName + "_prefix_bf16";
    case FlashEdgesRole::suffix:
      return std::string("flashvsr_plus_") + kGeometryName + "_suffix_bf16";
  }
  throw std::invalid_argument("FlashVSR+ edge role differs");
}

void contract(FlashEdgesRole role, std::size_t height, std::size_t width,
              FlashPorts& inputs, FlashPorts& outputs) {
  const ov::Shape latent{1, 16, kFrames, height / 8, width / 8};
  const ov::Shape tokens{1, kFrames * (height / 16) * (width / 16), kChannels};
  const ov::Shape timestep{1, 1, kChannels};
  const ov::Shape modulation{1, 6, kChannels};
  const ov::Shape embedding{1, kEmbedding};

  switch (role) {
    case FlashEdgesRole::prefix:
      add(inputs, "plus_f4_3840x2176_x", latent);
      add(inputs, "t", timestep);
      add(inputs, "t_mod", modulation);
      add(inputs, "weight__patch_embedding_weight", {1536, 16, 1, 2, 2});
      add(inputs, "weight__patch_embedding_bias", {1536});
      add(outputs, "plus_f4_3840x2176_tokens_out", tokens);
      add(outputs, "plus_f4_3840x2176_t_out", timestep);
      add(outputs, "plus_f4_3840x2176_t_mod_out", modulation);
      add(outputs, "plus_f4_3840x2176_embedding_out", embedding);
      break;
    case FlashEdgesRole::suffix:
      add(inputs, "plus_f4_3840x2176_tokens_in", tokens);
      add(inputs, "plus_f4_3840x2176_t_in", timestep);
      add(inputs, "weight__head_modulation", {1, 2, 1536});
      add(inputs, "weight__head_proj_weight", {64, 1536});
      add(inputs, "weight__head_proj_bias", {64});
      add(outputs, "plus_f4_3840x2176_out", latent);
      break;
    default:
      throw std::invalid_argument("FlashVSR+ edge role differs");
  }
}

std::vector<FlashConstantEdit> buildEdits(FlashEdgesRole role,
                                          std::size_t targetHeight,
                                          std::size_t targetWidth) {
  const auto sh = static_cast<std::int64_t>(kUhdHeight / 16U);
  const auto sw = static_cast<std::int64_t>(kUhdWidth / 16U);
  const auto th = static_cast<std::int64_t>(targetHeight / 16U);
  const auto tw = static_cast<std::int64_t>(targetWidth / 16U);
  switch (role) {
    case FlashEdgesRole::prefix:
      return {{"Constant_13", "Reshape", 1U,
               {1, 4 * sh * sw, static_cast<std::int64_t>(kChannels)},
               {1, 4 * th * tw, static_cast<std::int64_t>(kChannels)}}};
    case FlashEdgesRole::suffix:
      return {
          {"Constant_73", "Reshape", 1U, {1, 4, sh, sw, 1, 2, 2, 16}, {1, 4, th, tw, 1, 2, 2, 16}},
          {"Constant_79", "Reshape", 1U,
           {1, 16, 4, static_cast<std::int64_t>(kUhdHeight / 8U), static_cast<std::int64_t>(kUhdWidth / 8U)},
           {1, 16, 4, static_cast<std::int64_t>(targetHeight / 8U), static_cast<std::int64_t>(targetWidth / 8U)}}};
  }
  throw std::invalid_argument("FlashVSR+ edge role differs");
}

}  // namespace

void validateFlashEdgesModel(const ov::Model& model, FlashEdgesRole role,
                             std::size_t height, std::size_t width) {
  validateWorkingGeometry(height, width);

  FlashPorts inputs, outputs;
  contract(role, height, width, inputs, outputs);
  validateFlashStructuralModel(model, inputs, outputs);

  require(model.get_friendly_name() == friendlyNameForRole(role),
          "edge model friendly name differs");
}

void prepareFlashEdgesModel(ov::Model& model, FlashEdgesRole role,
                            const FlashGeometry& geometry) {
  requireCanonicalGeometry(geometry);
  const auto expectedName = friendlyNameForRole(role);
  require(model.get_friendly_name() == expectedName, "edge model friendly name differs");
  FlashPorts sourceInputs, sourceOutputs, targetInputs, targetOutputs;
  contract(role, kUhdHeight, kUhdWidth, sourceInputs, sourceOutputs);
  contract(role, geometry.workingHeight, geometry.workingWidth, targetInputs, targetOutputs);
  applyFlashSpatialEdits(model, sourceInputs, sourceOutputs, targetInputs, targetOutputs,
                         buildEdits(role, geometry.workingHeight, geometry.workingWidth));
  require(model.get_friendly_name() == expectedName, "edge model friendly name differs");
}

}  // namespace otc::upscale
