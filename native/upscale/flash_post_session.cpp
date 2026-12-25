#include "flash_post_session.hpp"

#include "flash_host_memory.hpp"
#include "flash_model.hpp"
#include "flash_pre_session.hpp"
#include "flash_ops.hpp"
#include "flash-assets/flash_post_assets.hpp"
#include "verified_kernel_files.hpp"

#include <openvino/op/assign.hpp>
#include <openvino/op/result.hpp>

#include <array>
#include <future>
#include <map>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace otc::upscale {
namespace {

void require(bool value, const std::string& message) {
  if (!value) throw std::runtime_error("FlashVSR+ POST: " + message);
}

const ov::Shape kRows{1, 4096, 1536};
const ov::Shape kContext{12, 16, 128, 128};
const ov::Shape kCross{1, 512, 1536};
const ov::Shape kGate{1, 1, 1536};

struct StateContract {
  const char* outputName;
  const char* variableId;
};

const std::array<StateContract, 2> kStateContracts{{
    {"ffn2_linear_storage", "plus_post_ffn2_state_ffn2_linear_storage"},
    {"ffn2_gate_storage", "plus_post_ffn2_state_ffn2_gate_storage"}}};

FlashPorts inputPorts() {
  FlashPorts ports{{"x", {ov::element::bf16, kRows}},
          {"self_context_0", {ov::element::bf16, kContext}},
          {"self_context_1", {ov::element::bf16, kContext}},
          {"cross_k", {ov::element::bf16, kCross}},
          {"cross_v", {ov::element::bf16, kCross}},
          {"gate_msa", {ov::element::bf16, kGate}},
          {"shift_mlp", {ov::element::bf16, kGate}},
          {"scale_mlp", {ov::element::bf16, kGate}},
          {"gate_mlp", {ov::element::bf16, kGate}}};
  for (const auto& weight : kFlashPostWeights)
    require(ports.emplace(weight.port_name,
                           std::make_pair(ov::element::bf16, flashWeightShape(weight))).second,
            "duplicate weight name");
  return ports;
}

FlashPorts portableOutputPorts() {
  FlashPorts ports{{"x_out", {ov::element::bf16, kRows}}};
  for (const auto& state : kStateContracts)
    ports.emplace(state.outputName, std::make_pair(ov::element::bf16, kRows));
  return ports;
}

const std::array<ModelAssetPin, 30>& layerPins(FlashMode mode) {
  switch (mode) {
    case FlashMode::turbo: return kFlashPostTurboBins;
    case FlashMode::base: return kFlashPostBaseBins;
  }
  throw std::invalid_argument("FlashVSR+ mode differs");
}

VerifiedKernelSpec kernelSpec() {
  return {kFlashPostConfig,
          {VerifiedKernelSourceSpec{kFlashPostBridgeSource, 3},
           VerifiedKernelSourceSpec{kFlashPostSparseSource, 1}}, 2};
}

} // namespace

void prepareFlashPostModel(ov::Model& model) {
  // The source is stateless at this point, so use the same structural guard as
  // the other fixed graphs before mutating it into the stateful POST form.
  validateFlashStructuralModel(model, inputPorts(), portableOutputPorts());
  const auto value = [&](const char* name) {
    const auto result = std::dynamic_pointer_cast<ov::op::v0::Result>(
        model.output(name).get_node_shared_ptr());
    require(result && result->input_value(0).get_index() == 0,
            "portable source must expose canonical Result nodes");
    return result->input_value(0).get_node_shared_ptr();
  };
  const auto linear = value("ffn2_linear_storage");
  const auto gate = value("ffn2_gate_storage");
  const auto output = value("x_out");
  const auto consumes = [](const std::shared_ptr<ov::Node>& node,
                           const std::shared_ptr<ov::Node>& source) {
    std::size_t count = 0;
    for (const auto& input : node->input_values())
      count += input.get_node_shared_ptr() == source;
    return count;
  };
  require(std::string(linear->get_type_name()) == "Add" &&
              std::string(gate->get_type_name()) == "Multiply" &&
              std::string(output->get_type_name()) == "Add" &&
              consumes(gate, linear) == 1 && consumes(output, gate) == 1,
          "portable FFN2 chain differs");
  std::size_t matmuls = 0;
  for (const auto& input : linear->input_values())
    matmuls += std::string(input.get_node()->get_type_name()) == "MatMul";
  require(matmuls == 1, "portable FFN2 linear Add must consume one MatMul");
  for (const auto& state : kStateContracts) {
    const auto result = std::dynamic_pointer_cast<ov::op::v0::Result>(
        model.output(state.outputName).get_node_shared_ptr());
    auto variable = std::make_shared<ov::op::util::Variable>(ov::op::util::VariableInfo{
        ov::PartialShape(kRows), ov::element::bf16, state.variableId});
    auto assign = std::make_shared<ov::op::v6::Assign>(result->input_value(0), variable);
    assign->set_friendly_name("assign_" + std::string(state.variableId));
    assign->output(0).set_names({state.outputName});
    model.remove_result(result);
    model.add_variables({variable});
    model.add_sinks({assign});
  }
  // The computed source nodes and their BF16 types are unchanged. Only storage
  // ownership changes; both states are overwritten on every complete call.
  model.validate_nodes_and_infer_types();
  validateFlashPostModel(model);
}

void validateFlashPostModel(const ov::Model& model) {
  validateFlashPorts(model.inputs(), inputPorts());
  validateFlashPorts(model.outputs(), FlashPorts{{"x_out", {ov::element::bf16, kRows}}});
  std::set<std::string> expected;
  for (const auto& state : kStateContracts) expected.insert(state.variableId);
  std::set<std::string> variables, assigns;
  require(model.get_variables().size() == 2 && model.get_sinks().size() == 2,
          "exactly two owning Assign states required");
  for (const auto& variable : model.get_variables()) {
    const auto info = variable->get_info();
    require(variables.insert(info.variable_id).second && info.data_type == ov::element::bf16 &&
                info.data_shape.is_static() && info.data_shape.to_shape() == kRows,
            "state variable ABI differs");
  }
  for (const auto& sink : model.get_sinks()) {
    const auto assign = std::dynamic_pointer_cast<ov::op::v6::Assign>(sink);
    require(assign && assigns.insert(assign->get_variable_id()).second &&
                assign->get_input_element_type(0) == ov::element::bf16 &&
                assign->get_input_partial_shape(0).is_static() &&
                assign->get_input_shape(0) == kRows, "Assign ABI differs");
  }
  require(variables == expected && assigns == expected, "state IDs differ");
  std::map<std::string, std::size_t> custom;
  for (const auto& node : model.get_ordered_ops()) {
    const std::string kind = node->get_type_name();
    require(kind != "ReadValue", "state feedback is forbidden");
    if (kind.rfind("Otc", 0) == 0) ++custom[kind];
  }
  require(custom == std::map<std::string, std::size_t>{{"OtcCrossQPack", 2},
              {"OtcCrossKVPack", 4}, {"OtcCrossContextUnpack", 2}, {"OtcCrossPreciseXmx", 2}},
          "precise bridge custom-operation set differs");
}

class FlashPostSession::Impl final {
 public:
  Impl(ov::Core& core, ov::RemoteContext context, std::filesystem::path assets, FlashMode mode)
      : assets_(std::move(assets)), mode_(mode),
        kernels_(VerifiedKernelFiles::open(assets_, kernelSpec())),
        structural_(readModelIr(assets_, kFlashPostXml, layerPins(mode_)[0], flashWeightSpans(kFlashPostWeights))) {
    registerFlashOps(core);
    const ov::Tensor bin(ov::element::u8, {structural_.binBytes()}, structural_.binData());
    auto model = core.read_model(structural_.xml(), bin);
    prepareFlashPostModel(*model);
    configureFlashCrossPacking(*model, flashUsesPackedKv(core, context));
    stage_ = std::make_unique<FlashGpuStage>(core, std::move(context), model,
        flashStageWeights(kFlashPostWeights), FlashPrecision::source, kernels_.configPath());
    stage_->bind(structural_);
  }

  ~Impl() { cancelPrefetch(); }

  void setLayerRetention(bool retain) noexcept { retainLayers_ = retain; }

  void clearLayerCache() noexcept {
    cancelPrefetch();
    retainLayers_ = false;
    for (auto& slot : extra_) slot.reset();
    cachedExtraCount_ = 0U;
  }

  std::size_t cachedExtraLayerCount() const noexcept { return cachedExtraCount_; }
  std::size_t cacheHits() const noexcept { return cacheHits_; }
  std::size_t diskReads() const noexcept { return diskReads_; }
  std::size_t uploads() const noexcept { return uploads_; }

  bool prefetchLayer(std::size_t layer) {
    const auto& pins = layerPins(mode_);
    if (layer >= pins.size()) throw std::out_of_range("FlashVSR+ POST: layer index is outside [0,30)");
    if (prefetchedLayer_ == layer && prefetched_.valid()) return true;
    cancelPrefetch();
    if (retainedOwner(layer) != nullptr) return true;
    try {
      const auto assets = assets_;
      const auto pin = pins[layer];
      prefetched_ = std::async(std::launch::async, [assets, pin]() {
        return readModelIr(assets, kFlashPostXml, pin,
                           flashWeightSpans(kFlashPostWeights));
      });
      prefetchedLayer_ = layer;
      return true;
    } catch (const std::bad_alloc&) {
      prefetchedLayer_.reset();
      return false;
    }
  }

  void bindLayer(std::size_t layer) {
    stage_->invalidate();
    const auto& pins = layerPins(mode_);
    require(layer < pins.size(), "layer index is outside [0,30)");
    // Consume a matching in-flight prefetch first so an admitted hit can never
    // bypass an already failed required read.
    if (prefetchedLayer_ == layer && prefetched_.valid()) {
      prefetchedLayer_.reset();
      ModelOwnedIr owner = [&] {
        try {
          return prefetched_.get();
        } catch (const std::bad_alloc&) {
          throw FlashOwnerAllocError{};
        }
      }();
      ++diskReads_;
      stage_->bind(owner);
      ++uploads_;
      retainIfEnabled(layer, std::move(owner));
      return;
    }
    cancelPrefetch();
    if (const auto* hit = retainedOwner(layer)) {
      ++cacheHits_;
      stage_->bind(*hit);
      ++uploads_;
      return;
    }
    ModelOwnedIr owner = [&] {
      try {
        return readModelIr(assets_, kFlashPostXml, pins[layer], flashWeightSpans(kFlashPostWeights));
      } catch (const std::bad_alloc&) {
        throw FlashOwnerAllocError{};
      }
    }();
    ++diskReads_;
    stage_->bind(owner);
    ++uploads_;
    retainIfEnabled(layer, std::move(owner));
  }

  void run(const FlashPostInputs& inputs, const ov::Tensor& output) {
    stage_->run({{"x", inputs.x}, {"self_context_0", inputs.selfContext0},
        {"self_context_1", inputs.selfContext1}, {"cross_k", inputs.crossK},
        {"cross_v", inputs.crossV}, {"gate_msa", inputs.gateMsa},
        {"shift_mlp", inputs.shiftMlp}, {"scale_mlp", inputs.scaleMlp},
        {"gate_mlp", inputs.gateMlp}}, {{"x_out", output}});
  }

  void suspend() noexcept {
    cancelPrefetch();
    stage_->suspend();
  }

 private:
  const ModelOwnedIr* retainedOwner(std::size_t layer) const noexcept {
    if (!retainLayers_) return nullptr;
    if (layer == 0U) return &structural_;
    const auto& slot = extra_.at(layer - 1U);
    return slot ? &(*slot) : nullptr;
  }

  void retainIfEnabled(std::size_t layer, ModelOwnedIr&& owner) {
    if (!retainLayers_ || layer == 0U) return;
    auto& slot = extra_.at(layer - 1U);
    if (!slot.has_value()) ++cachedExtraCount_;
    slot.emplace(std::move(owner));
  }

  void cancelPrefetch() noexcept {
    prefetchedLayer_.reset();
    if (!prefetched_.valid()) return;
    try {
      (void)prefetched_.get();
    } catch (...) {
    }
  }

  std::filesystem::path assets_;
  FlashMode mode_;
  VerifiedKernelFiles kernels_;
  ModelOwnedIr structural_;
  std::array<std::optional<ModelOwnedIr>, kFlashExtraLayerCount> extra_;
  std::size_t cachedExtraCount_ = 0U;
  std::size_t cacheHits_ = 0U;
  std::size_t diskReads_ = 1U;
  std::size_t uploads_ = 1U;
  bool retainLayers_ = false;
  std::unique_ptr<FlashGpuStage> stage_;
  std::optional<std::size_t> prefetchedLayer_;
  std::future<ModelOwnedIr> prefetched_;
};

FlashPostSession::FlashPostSession(ov::Core& core, ov::RemoteContext context,
                                 std::filesystem::path assets, FlashMode mode)
    : impl_(std::make_unique<Impl>(core, std::move(context), std::move(assets), mode)) {}
FlashPostSession::~FlashPostSession() = default;
FlashPostSession::FlashPostSession(FlashPostSession&&) noexcept = default;
FlashPostSession& FlashPostSession::operator=(FlashPostSession&&) noexcept = default;
void FlashPostSession::setLayerRetention(bool retain) noexcept { impl_->setLayerRetention(retain); }
void FlashPostSession::clearLayerCache() noexcept { impl_->clearLayerCache(); }
std::size_t FlashPostSession::cachedExtraLayerCount() const noexcept { return impl_->cachedExtraLayerCount(); }
std::size_t FlashPostSession::cacheHits() const noexcept { return impl_->cacheHits(); }
std::size_t FlashPostSession::diskReads() const noexcept { return impl_->diskReads(); }
std::size_t FlashPostSession::uploads() const noexcept { return impl_->uploads(); }
bool FlashPostSession::prefetchLayer(std::size_t layer) { return impl_->prefetchLayer(layer); }
void FlashPostSession::bindLayer(std::size_t layer) { impl_->bindLayer(layer); }
void FlashPostSession::run(const FlashPostInputs& inputs, const ov::Tensor& output) {
  impl_->run(inputs, output);
}
void FlashPostSession::suspend() noexcept { impl_->suspend(); }

} // namespace otc::upscale
