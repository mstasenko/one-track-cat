#include "flash_lq_session.hpp"

#include "flash-assets/flash_lq_assets.hpp"
#include "flash_lq_model.hpp"

#include <array>
#include <stdexcept>
#include <utility>

namespace otc::upscale {
namespace {

FlashGeometry canonicalGeometry(const FlashGeometry& geometry) {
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
  return canonical;
}

const std::array<ModelAssetPin, 3>& modeBins(FlashMode mode) {
  switch (mode) {
    case FlashMode::turbo: return kFlashLqTurboBins;
    case FlashMode::base: return kFlashLqBaseBins;
  }
  throw std::invalid_argument("FlashVSR+ LQ mode differs");
}

// The structural constants borrow this owner. Destroy the request/model before
// its backing bytes, just as PRE/POST do; learned uploads are synchronous.
struct ProjectionStage final {
  ModelOwnedIr owner;
  std::unique_ptr<FlashGpuStage> gpu;

  template<class Bindings>
  ProjectionStage(ov::Core& core, const ov::RemoteContext& context,
                  const std::filesystem::path& assets,
                  const ModelAssetPin& xmlPin, const ModelAssetPin& binPin,
                  const Bindings& bindings, FlashLqRole role,
                  const FlashGeometry& geometry)
      : owner(readModelIr(assets, xmlPin, binPin, flashWeightSpans(bindings))) {
    const ov::Tensor bin(ov::element::u8, {owner.binBytes()}, owner.binData());
    auto model = core.read_model(owner.xml(), bin);
    prepareFlashLqModel(*model, role, geometry);
    gpu = std::make_unique<FlashGpuStage>(core, context, model,
        flashStageWeights(bindings), FlashPrecision::pluginDefault, std::string{},
        std::vector<std::string>{}, FlashOutputCheck::bf16);
    gpu->bind(owner);
  }
};

} // namespace

class FlashLqSession::Impl final {
 public:
  Impl(ov::Core& core, ov::RemoteContext context,
       const std::filesystem::path& assets, FlashMode mode,
       FlashGeometry geometry)
      : core_(core), context_(std::move(context)), assets_(assets), mode_(mode),
        geometry_(canonicalGeometry(geometry)) {
    const auto& bins = modeBins(mode);
    startup_ = std::make_unique<ProjectionStage>(core, context_, assets,
        kFlashLqStartupXml, bins[0], kFlashLqStartupWeights, FlashLqRole::startup, geometry_);
    cache1_[0] = flashDeviceTensor(context_, ov::element::bf16,
        {1, 768, 2, geometry_.tokenHeight, geometry_.tokenWidth});
    cache2_[0] = flashDeviceTensor(context_, ov::element::bf16,
        {1, 2048, 2, geometry_.tokenHeight, geometry_.tokenWidth});
  }

  void start(const ov::Tensor& frame) {
    if (failed_ || started_) throw std::logic_error("FlashVSR+ LQ startup is not available");
    try {
      startup_->gpu->run({{"video", frame}}, {{"cache1", cache1_[0]}, {"cache2", cache2_[0]}});
      // Startup never runs again. Retire its bank/workspace before compiling
      // steady stages, so admission need not cover all three stages at once.
      startup_.reset();
      const auto& bins = modeBins(mode_);
      prefix_ = std::make_unique<ProjectionStage>(core_, context_, assets_,
          kFlashLqPrefixXml, bins[1], kFlashLqPrefixWeights, FlashLqRole::prefix, geometry_);
      suffix_ = std::make_unique<ProjectionStage>(core_, context_, assets_,
          kFlashLqSuffixXml, bins[2], kFlashLqSuffixWeights, FlashLqRole::suffix, geometry_);
      started_ = true;
    } catch (...) {
      invalidate();
      throw;
    }
  }

  void project(const ov::Tensor& frames, const ov::Tensor& output) {
    if (failed_ || !started_) throw std::logic_error("FlashVSR+ LQ stream is not ready");
    const auto next = 1U - current_;
    try {
      if (!cache1_[next])
        cache1_[next] = flashDeviceTensor(context_, ov::element::bf16,
            {1, 768, 2, geometry_.tokenHeight, geometry_.tokenWidth});
      if (!cache2_[next])
        cache2_[next] = flashDeviceTensor(context_, ov::element::bf16,
            {1, 2048, 2, geometry_.tokenHeight, geometry_.tokenWidth});
      prefix_->gpu->run({{"video", frames}, {"old_cache1", cache1_[current_]}},
          {{"cache1", cache1_[next]}, {"cache2", cache2_[next]}});
      suffix_->gpu->run({{"old_cache2", cache2_[current_]}, {"current_cache2", cache2_[next]}},
          {{"projected", output}});
      // Do not publish a partially advanced cache pair if either stage fails.
      current_ = next;
    } catch (...) {
      invalidate();
      throw;
    }
  }

  void suspend() noexcept {
    if (startup_) startup_->gpu->suspend();
    if (prefix_) prefix_->gpu->suspend();
    if (suffix_) suffix_->gpu->suspend();
    // Drop inactive ping-pong outputs (~368 MB VRAM at 4K); current_ holds causal state.
    cache1_[1U - current_] = ov::Tensor{};
    cache2_[1U - current_] = ov::Tensor{};
  }

 private:
  void invalidate() noexcept {
    failed_ = true;
    if (startup_) startup_->gpu->invalidate();
    if (prefix_) prefix_->gpu->invalidate();
    if (suffix_) suffix_->gpu->invalidate();
  }

  ov::Core core_; // Share the original Core implementation for deferred compilation.
  ov::RemoteContext context_;
  std::filesystem::path assets_;
  FlashMode mode_;
  FlashGeometry geometry_;
  std::array<ov::Tensor, 2> cache1_, cache2_;
  std::unique_ptr<ProjectionStage> startup_, prefix_, suffix_;
  std::size_t current_ = 0;
  bool started_ = false;
  bool failed_ = false;
};

FlashLqSession::FlashLqSession(ov::Core& core, ov::RemoteContext context,
                             std::filesystem::path assets, FlashMode mode,
                             FlashGeometry geometry)
    : impl_(std::make_unique<Impl>(core, std::move(context), assets, mode, geometry)) {}
FlashLqSession::~FlashLqSession() = default;
FlashLqSession::FlashLqSession(FlashLqSession&&) noexcept = default;
FlashLqSession& FlashLqSession::operator=(FlashLqSession&&) noexcept = default;
void FlashLqSession::start(const ov::Tensor& frame) { impl_->start(frame); }
void FlashLqSession::project(const ov::Tensor& frames, const ov::Tensor& output) {
  impl_->project(frames, output);
}
void FlashLqSession::suspend() noexcept { impl_->suspend(); }

} // namespace otc::upscale
