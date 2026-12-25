#include "flash_pre_session.hpp"

#include "flash-assets/flash_pre_assets.hpp"
#include "flash_host_memory.hpp"
#include "flash_pre_model.hpp"

#include <array>
#include <optional>

namespace otc::upscale {
namespace {

const std::array<ModelAssetPin, 30>& layerPins(FlashMode mode) {
  switch (mode) {
    case FlashMode::turbo: return kFlashPreTurboBins;
    case FlashMode::base: return kFlashPreBaseBins;
  }
  throw std::invalid_argument("FlashVSR+ mode differs");
}

} // namespace

class FlashPreSession::Impl final {
 public:
  Impl(ov::Core& core, ov::RemoteContext context, std::filesystem::path assets, FlashMode mode)
      : assets_(std::move(assets)), mode_(mode),
        structural_(readModelIr(assets_, kFlashPreXml, layerPins(mode_)[0], flashWeightSpans(kFlashPreWeights))) {
    const ov::Tensor bin(ov::element::u8, {structural_.binBytes()}, structural_.binData());
    auto model = core.read_model(structural_.xml(), bin);
    prepareFlashPreModel(*model);
    stage_ = std::make_unique<FlashGpuStage>(core, std::move(context), model,
        flashStageWeights(kFlashPreWeights), FlashPrecision::pluginDefault, std::string{},
        std::vector<std::string>{"q_finite", "kv_finite"});
    stage_->bind(structural_);
  }

  void setLayerRetention(bool retain) noexcept { retainLayers_ = retain; }

  void clearLayerCache() noexcept {
    retainLayers_ = false;
    for (auto& slot : extra_) slot.reset();
    cachedExtraCount_ = 0U;
  }

  std::size_t cachedExtraLayerCount() const noexcept { return cachedExtraCount_; }
  std::size_t cacheHits() const noexcept { return cacheHits_; }
  std::size_t diskReads() const noexcept { return diskReads_; }
  std::size_t uploads() const noexcept { return uploads_; }

  void bindLayer(std::size_t layer) {
    stage_->invalidate();
    const auto& pins = layerPins(mode_);
    if (layer >= pins.size()) throw std::out_of_range("FlashVSR+ layer index is outside [0,30)");
    if (const auto* hit = retainedOwner(layer)) {
      ++cacheHits_;
      stage_->bind(*hit);
      ++uploads_;
      return;
    }
    ModelOwnedIr owner = [&] {
      try {
        return readModelIr(assets_, kFlashPreXml, pins[layer], flashWeightSpans(kFlashPreWeights));
      } catch (const std::bad_alloc&) {
        throw FlashOwnerAllocError{};
      }
    }();
    ++diskReads_;
    stage_->bind(owner);
    ++uploads_;
    if (retainLayers_ && layer != 0U) {
      auto& slot = extra_.at(layer - 1U);
      if (!slot.has_value()) ++cachedExtraCount_;
      slot.emplace(std::move(owner));
    }
  }

  void run(const FlashPreInputs& in, const FlashPreOutputs& out) {
    stage_->run({{"x", in.x}, {"t_mod", in.tMod}, {"rope_cos", in.ropeCos}, {"rope_sin", in.ropeSin}},
        {{"gate_msa", out.gateMsa}, {"shift_mlp", out.shiftMlp}, {"scale_mlp", out.scaleMlp},
         {"gate_mlp", out.gateMlp}, {"q_pooled", out.qPooled}, {"k_pooled", out.kPooled},
         {"q_device_0", out.qDevice0}, {"q_device_1", out.qDevice1},
         {"k_device", out.kDevice}, {"v_device", out.vDevice}});
  }

  void suspend() noexcept { stage_->suspend(); }

 private:
  const ModelOwnedIr* retainedOwner(std::size_t layer) const noexcept {
    if (!retainLayers_) return nullptr;
    if (layer == 0U) return &structural_;
    const auto& slot = extra_.at(layer - 1U);
    return slot ? &(*slot) : nullptr;
  }

  std::filesystem::path assets_;
  FlashMode mode_;
  ModelOwnedIr structural_;
  std::array<std::optional<ModelOwnedIr>, kFlashExtraLayerCount> extra_;
  std::size_t cachedExtraCount_ = 0U;
  std::size_t cacheHits_ = 0U;
  std::size_t diskReads_ = 1U;
  std::size_t uploads_ = 1U;
  bool retainLayers_ = false;
  std::unique_ptr<FlashGpuStage> stage_;
};

FlashPreSession::FlashPreSession(ov::Core& core, ov::RemoteContext context,
                               std::filesystem::path assets, FlashMode mode)
    : impl_(std::make_unique<Impl>(core, std::move(context), std::move(assets), mode)) {}
FlashPreSession::~FlashPreSession() = default;
FlashPreSession::FlashPreSession(FlashPreSession&&) noexcept = default;
FlashPreSession& FlashPreSession::operator=(FlashPreSession&&) noexcept = default;
void FlashPreSession::setLayerRetention(bool retain) noexcept { impl_->setLayerRetention(retain); }
void FlashPreSession::clearLayerCache() noexcept { impl_->clearLayerCache(); }
std::size_t FlashPreSession::cachedExtraLayerCount() const noexcept { return impl_->cachedExtraLayerCount(); }
std::size_t FlashPreSession::cacheHits() const noexcept { return impl_->cacheHits(); }
std::size_t FlashPreSession::diskReads() const noexcept { return impl_->diskReads(); }
std::size_t FlashPreSession::uploads() const noexcept { return impl_->uploads(); }
void FlashPreSession::bindLayer(std::size_t layer) { impl_->bindLayer(layer); }
void FlashPreSession::run(const FlashPreInputs& inputs, const FlashPreOutputs& outputs) {
  impl_->run(inputs, outputs);
}
void FlashPreSession::suspend() noexcept { impl_->suspend(); }

} // namespace otc::upscale
