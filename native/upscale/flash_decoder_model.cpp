#include "flash_decoder_model.hpp"

#include "flash-assets/flash_decoder_assets.hpp"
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

void add(FlashPorts& ports, const std::string& name, ov::Shape shape) {
  if (!ports.emplace(name, std::make_pair(ov::element::bf16, std::move(shape))).second)
    throw std::runtime_error("FlashVSR+ decoder: duplicate contract port");
}

template<class Bindings>
void addWeights(FlashPorts& inputs, const Bindings& bindings) {
  for (const auto& weight : bindings)
    add(inputs, weight.port_name, flashWeightShape(weight));
}

// Histories are explicit Parameters/Results, not hidden request state. Front
// state names differ at the two boundaries so IR round-tripping cannot alias
// the old and new roots. Growth uses its measured S0/S1/S2 output names.
void addHistories(FlashPorts& inputs, FlashPorts& outputs,
                  std::size_t channels, std::size_t height, std::size_t width,
                  std::size_t firstResidual, bool front) {
  const ov::Shape shape{1, channels, height, width};
  for (std::size_t i = 0; i < 3; ++i) {
    const auto name = "mem_" + std::to_string(channels) + "_" + std::to_string(i);
    add(inputs, name, shape);
    add(outputs, front ? name + "_out" : "S" + std::to_string(i), shape);
    add(outputs, "residual_linear_" + std::to_string(firstResidual + i), shape);
  }
}

const char* friendlyNameForRole(FlashDecoderRole role) {
  switch (role) {
    case FlashDecoderRole::front: return "tcdecoder_phase_front";
    case FlashDecoderRole::grow: return "tcdecoder_growth_history_tile";
    case FlashDecoderRole::frame: return "tcdecoder_remote_frame_child";
  }
  throw std::invalid_argument("FlashVSR+ decoder role differs");
}

void buildContract(FlashDecoderRole role, const FlashDecoderPlan& plan,
                   FlashPorts& inputs, FlashPorts& outputs) {
  const auto h8 = plan.geometry.workingHeight / 8U;
  const auto w8 = plan.geometry.workingWidth / 8U;
  const auto h4 = plan.compactRows;
  const auto w4 = plan.compactWidth;
  const auto t = plan.tileCompactRows;
  const auto gRows = plan.tileGrowthRows;
  const auto gWidth = plan.geometry.workingWidth / 2U;
  switch (role) {
    case FlashDecoderRole::front:
      add(inputs, "packed", {1, 784, h8, w8});
      addHistories(inputs, outputs, 512, h8, w8, 0, true);
      addHistories(inputs, outputs, 256, h4, w4, 3, true);
      addWeights(inputs, kFlashDecoderFrontWeights);
      add(outputs, "middle", {1, 256, h4, w4});
      break;
    case FlashDecoderRole::grow:
      add(inputs, "middle_in", {1, 256, t, w4});
      // Child banks are caller inputs, not persistent weight__ bindings.
      add(inputs, "grow_weight", {256, 256, 1, 1});
      addHistories(inputs, outputs, 128, gRows, gWidth, 6, false);
      addWeights(inputs, kFlashDecoderGrowWeights);
      add(outputs, "middle", {1, 128, gRows, gWidth});
      break;
    case FlashDecoderRole::frame:
      add(inputs, "middle", {1, 128, gRows, gWidth});
      add(inputs, "frame_grow", {128, 128, 1, 1});
      addWeights(inputs, kFlashDecoderFrameWeights);
      add(outputs, "frame", {1, 3, plan.tileRawRows, plan.geometry.workingWidth});
      break;
    default:
      throw std::invalid_argument("FlashVSR+ decoder role differs");
  }
}

void requireCanonicalPlan(const FlashDecoderPlan& plan) {
  const auto canonical = makeFlashDecoderPlan(plan.geometry);
  if (plan.compactRows != canonical.compactRows ||
      plan.compactWidth != canonical.compactWidth ||
      plan.lanes != canonical.lanes ||
      plan.tileCompactRows != canonical.tileCompactRows ||
      plan.tileGrowthRows != canonical.tileGrowthRows ||
      plan.tileRawRows != canonical.tileRawRows ||
      plan.tiles != canonical.tiles)
    throw std::invalid_argument("FlashVSR+ decoder: plan is not canonical");
}

std::vector<FlashConstantEdit> buildEdits(FlashDecoderRole role,
                                          const FlashDecoderPlan& source,
                                          const FlashDecoderPlan& target) {
  std::vector<FlashConstantEdit> edits;
  if (role == FlashDecoderRole::front) {
    const auto sh8 = static_cast<std::int64_t>(source.geometry.workingHeight / 8U);
    const auto sw8 = static_cast<std::int64_t>(source.geometry.workingWidth / 8U);
    const auto th8 = static_cast<std::int64_t>(target.geometry.workingHeight / 8U);
    const auto tw8 = static_cast<std::int64_t>(target.geometry.workingWidth / 8U);
    const auto sh4 = static_cast<std::int64_t>(source.compactRows);
    const auto sw4 = static_cast<std::int64_t>(source.compactWidth);
    const auto th4 = static_cast<std::int64_t>(target.compactRows);
    const auto tw4 = static_cast<std::int64_t>(target.compactWidth);
    edits.push_back({"Constant_26", "Reshape", 1U, {1, 1024, sh8, sw8}, {1, 1024, th8, tw8}});
    edits.push_back({"Constant_49", "Reshape", 1U, {1, 1024, sh8, sw8}, {1, 1024, th8, tw8}});
    edits.push_back({"Constant_72", "Reshape", 1U, {1, 1024, sh8, sw8}, {1, 1024, th8, tw8}});
    edits.push_back({"Constant_102", "Reshape", 1U, {1, 512, sh4, sw4}, {1, 512, th4, tw4}});
    edits.push_back({"Constant_125", "Reshape", 1U, {1, 512, sh4, sw4}, {1, 512, th4, tw4}});
    edits.push_back({"Constant_148", "Reshape", 1U, {1, 512, sh4, sw4}, {1, 512, th4, tw4}});
  } else if (role == FlashDecoderRole::grow) {
    const auto sg = static_cast<std::int64_t>(source.tileGrowthRows);
    const auto sw2 = static_cast<std::int64_t>(source.geometry.workingWidth / 2U);
    const auto tg = static_cast<std::int64_t>(target.tileGrowthRows);
    const auto tw2 = static_cast<std::int64_t>(target.geometry.workingWidth / 2U);
    edits.push_back({"Constant_204", "Reshape", 1U, {1, 256, sg, sw2}, {1, 256, tg, tw2}});
    edits.push_back({"Constant_227", "Reshape", 1U, {1, 256, sg, sw2}, {1, 256, tg, tw2}});
    edits.push_back({"Constant_250", "Reshape", 1U, {1, 256, sg, sw2}, {1, 256, tg, tw2}});
  }
  return edits;
}

}  // namespace

void validateFlashDecoderModel(const ov::Model& model, FlashDecoderRole role,
                               std::size_t height, std::size_t width) {
  if (!(height && width && height <= 3840U && width <= 3840U &&
        height % 128U == 0U && width % 128U == 0U &&
        height * width <= kUhdHeight * kUhdWidth))
    throw std::invalid_argument("FlashVSR+ decoder: working geometry is not admitted");
  const auto plan = makeFlashDecoderPlan(makeFlashGeometry(height, width));
  const auto* friendlyName = friendlyNameForRole(role);
  FlashPorts inputs, outputs;
  buildContract(role, plan, inputs, outputs);
  validateFlashStructuralModel(model, inputs, outputs);
  if (model.get_friendly_name() != friendlyName)
    throw std::runtime_error("FlashVSR+ decoder friendly name differs");
}

void prepareFlashDecoderModel(ov::Model& model, FlashDecoderRole role,
                              const FlashDecoderPlan& plan) {
  requireCanonicalPlan(plan);
  const auto* friendlyName = friendlyNameForRole(role);
  if (model.get_friendly_name() != friendlyName)
    throw std::runtime_error("FlashVSR+ decoder friendly name differs");
  const auto sourcePlan = makeFlashDecoderPlan(makeFlashGeometry(kUhdHeight, kUhdWidth));
  FlashPorts sourceInputs, sourceOutputs, targetInputs, targetOutputs;
  buildContract(role, sourcePlan, sourceInputs, sourceOutputs);
  buildContract(role, plan, targetInputs, targetOutputs);
  applyFlashSpatialEdits(model, sourceInputs, sourceOutputs, targetInputs, targetOutputs,
                         buildEdits(role, sourcePlan, plan));
  if (model.get_friendly_name() != friendlyName)
    throw std::runtime_error("FlashVSR+ decoder friendly name differs");
}

}  // namespace otc::upscale
