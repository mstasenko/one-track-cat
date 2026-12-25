#include "flash_video.hpp"

#include "flash_decoder_frame.hpp"
#include "flash_decoder_session.hpp"
#include "flash_denoiser.hpp"
#include "flash_geometry.hpp"
#include "flash_lq_session.hpp"
#include "flash_stage.hpp"
#include "flash_stream.hpp"

#include <openvino/runtime/properties.hpp>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <deque>
#include <limits>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace otc::upscale {
namespace {

constexpr std::size_t kRgbChannels = 3U;
constexpr std::size_t kMaxParentBatchLimit = 4U;
constexpr std::size_t kMaxReadyFramesLimit = kMaxParentBatchLimit * 4U;
constexpr std::uint64_t kNoiseSeed = UINT64_C(0);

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
    throw std::invalid_argument("FlashVSR+ video: geometry is not canonical");
  return canonical;
}

void require(bool condition, const char* message) {
  if (!condition) throw std::invalid_argument(std::string("FlashVSR+ video: ") + message);
}

void validateMode(FlashMode mode) {
  switch (mode) {
    case FlashMode::turbo:
    case FlashMode::base:
      return;
  }
  throw std::invalid_argument("FlashVSR+ video mode is not recognized");
}

void validateDiscreteGpu(ov::Core& core, const ov::RemoteContext& context) {
  const auto device = context.get_device_name();
  require(device.size() > 4U && device.compare(0U, 4U, "GPU.") == 0 &&
              std::all_of(device.begin() + 4U, device.end(),
                          [](char value) { return value >= '0' && value <= '9'; }),
          "an explicitly resolved GPU context is required");
  ov::device::Type type;
  try {
    type = core.get_property(device, ov::device::type);
  } catch (const ov::Exception&) {
    throw std::invalid_argument("FlashVSR+ video cannot resolve GPU device type");
  }
  require(type == ov::device::Type::DISCRETE,
          "FlashVSR+ video requires a discrete GPU context");
}

std::uint64_t splitmix64(std::uint64_t& state) noexcept {
  std::uint64_t value = (state += UINT64_C(0x9e3779b97f4a7c15));
  value = (value ^ (value >> 30U)) * UINT64_C(0xbf58476d1ce4e5b9);
  value = (value ^ (value >> 27U)) * UINT64_C(0x94d049bb133111eb);
  return value ^ (value >> 31U);
}

double uniformOpen(std::uint64_t& state) noexcept {
  // Midpoints exclude log(0); calls consume one continuous Gaussian stream.
  return (static_cast<double>(splitmix64(state) >> 12U) + 0.5) * 0x1p-52;
}

std::uint16_t roundBf16(float value) {
  if (!std::isfinite(value)) throw std::runtime_error("FlashVSR+ video noise is non-finite");
  std::uint32_t bits = 0U;
  std::memcpy(&bits, &value, sizeof(bits));
  const auto result = static_cast<std::uint16_t>(
      (bits + 0x7fffU + ((bits >> 16U) & 1U)) >> 16U);
  if ((result & 0x7f80U) == 0x7f80U)
    throw std::runtime_error("FlashVSR+ video noise overflows BF16");
  return result;
}

void copyHostToRemote(ov::Tensor& remote, void* data) {
  require(data != nullptr, "remote upload has no host data");
  const ov::Tensor host(remote.get_element_type(), remote.get_shape(), data);
  auto destination = remote.as<ov::RemoteTensor>();
  destination.copy_from(host);
}

}  // namespace

class FlashVideoController::Impl final {
 public:
  Impl(ov::Core& core, ov::RemoteContext context,
       std::filesystem::path assets, std::filesystem::path scratch,
       FlashMode mode, FlashGeometry geometry, std::size_t sourceFrames, Reader reader,
       BeforeGpu beforeGpu, Progress progress, bool useHostTileHistory,
       bool keepDecoderAliveWithinCall, std::size_t maxParentBatch)
      : core_(core), context_(std::move(context)), assets_(std::move(assets)),
        scratch_(std::move(scratch)), mode_(mode), useHostTileHistory_(useHostTileHistory),
        keepDecoderAliveWithinCall_(keepDecoderAliveWithinCall),
        maxParentBatch_(std::clamp<std::size_t>(maxParentBatch, 1U, kMaxParentBatchLimit)),
        maxReadyFrames_(std::min(kMaxReadyFramesLimit, maxParentBatch_ * 4U)),
        geometry_(canonicalGeometry(geometry)),
        decoderPlan_(makeFlashDecoderPlan(geometry_)),
        rgbFrameBytes_(geometry_.visibleHeight * geometry_.visibleWidth * kRgbChannels),
        lqStartupWords_(kRgbChannels * geometry_.workingHeight * geometry_.workingWidth),
        lqGroupWords_(kRgbChannels * 4U * geometry_.workingHeight * geometry_.workingWidth),
        projectedWords_(geometry_.spatialTokens * 1536U),
        conditionWords_(4U * projectedWords_),
        latentWords_(16U * 4U * geometry_.latentHeight * geometry_.latentWidth),
        decoderPackedWords_(784U * geometry_.latentHeight * geometry_.latentWidth),
        plan_(sourceFrames, 4), source_(plan_, std::move(reader)),
        beforeGpu_(std::move(beforeGpu)), progress_(std::move(progress)) {
    validateMode(mode_);
    validateDiscreteGpu(core_, context_);
  }

  ~Impl() {
    if (decoder_) decoder_->suspend();
  }

  std::optional<SourceFrame> next() {
    if (failed_) throw std::logic_error("FlashVSR+ video controller has failed");
    if (!ready_.empty()) return popReady();
    try {
      while (true) {
        if (!active_) {
          if (source_.complete()) {
            require(publishedCount_ == plan_.outputFrames(),
                    "source reached EOS before all decoder frames were published");
            return std::nullopt;
          }
          if (denoiser_) denoiser_->checkMemoryPressure();
          const auto batch = source_.next();
          validateBatch(batch);
          // Device/model work starts only after geometry, reader output, and
          // all retained source frames in this first window are validated.
          callBeforeGpu();
          report(batch.callIndex, 0.0);
          ensureSessions(batch);
          prepareCall(batch);
        }

        const auto decoderStop = active_ ? std::min(active_->latentStop, plan_.requestedLatents()) : 0U;
        if (nextParent_ < decoderStop) {
          const std::size_t remaining = decoderStop - nextParent_;
          const std::size_t batchCount = keepDecoderAliveWithinCall_ ? 1U : std::min(maxParentBatch_, remaining);
          callBeforeGpu();
          for (std::size_t step = 0U; step < batchCount; ++step) {
            const bool keepAlive = keepDecoderAliveWithinCall_ || (step + 1U < batchCount);
            runDecoderParent(nextParent_++, keepAlive, step == 0U);
          }
          if (!ready_.empty()) return popReady();
          continue;
        }

        active_.reset();
        std::vector<std::uint16_t>().swap(latent_);
      }
    } catch (...) {
      fail();
      throw;
    }
  }

 private:
  void callBeforeGpu() {
    if (beforeGpu_) beforeGpu_();
  }

  void report(std::size_t callIndex, double fraction) {
    require(callIndex < plan_.callCount(), "progress call index exceeds the stream");
    const auto bounded = std::clamp(fraction, 0.0, 1.0);
    const auto whole = std::clamp(
        (static_cast<double>(callIndex) + bounded) /
            static_cast<double>(plan_.callCount()),
        0.0, 1.0);
    const auto monotonic = std::max(lastProgress_, whole);
    if (progress_ && (!progressStarted_ || monotonic > lastProgress_))
      progress_(monotonic);
    lastProgress_ = monotonic;
    progressStarted_ = true;
  }

  void validateBatch(const FlashSourceBatch& batch) const {
    require(batch.modelStop > batch.modelStart, "source window is empty");
    require(batch.modelStop - batch.modelStart <= 20U, "source window exceeds its 20-frame bound");
    for (const auto& source : batch.frames) {
      require(source.frame.width == static_cast<int>(geometry_.visibleWidth) &&
                  source.frame.height == static_cast<int>(geometry_.visibleHeight),
              "reader frame geometry differs from the Flash contract");
      require(source.frame.pixels.size() == rgbFrameBytes_,
              "reader frame is not contiguous RGB24 at the Flash geometry");
    }
  }

  void ensureSessions(const FlashSourceBatch& firstBatch) {
    if (denoiser_) return;
    require(firstBatch.callIndex == 0U && firstBatch.modelStart == 0U,
            "the first Flash call does not start at model frame zero");

    // Keep only the decoder's persistent roots while the other phases are
    // admitted. Its compiled requests/workspaces are not needed during LQ or
    // denoising and are explicitly retired before the next owner is built.
    decoder_ = std::make_unique<FlashDecoderSession>(
        core_, context_, assets_, decoderPlan_, plan_.sourceFrames(),
        useHostTileHistory_);
    decoder_->suspend();

    lq_ = std::make_unique<FlashLqSession>(core_, context_, assets_, mode_, geometry_);
    {
      std::vector<std::uint16_t> startupPacked(lqStartupWords_);
      auto startup = flashDeviceTensor(context_, ov::element::bf16,
                                       {1U, kRgbChannels, 1U, geometry_.workingHeight, geometry_.workingWidth});
      packStartup(0U, startup, startupPacked);
      lq_->start(startup);
      lq_->suspend();
    }
    // Denoiser construction reserves its bounded history and then suspends
    // its per-call stages. It is deliberately last: LQ startup roots above
    // are already gone and only the causal LQ/decoder owners remain.
    denoiser_ = std::make_unique<FlashDenoiserSession>(
        core_, context_, assets_, scratch_, mode_, geometry_, plan_.sourceFrames());
  }

  const std::uint8_t* sourcePixels(std::size_t modelFrame) const {
    const auto& source = source_.frame(modelFrame);
    require(source.frame.pixels.size() == rgbFrameBytes_, "source pixels changed during packing");
    return source.frame.pixels.data();
  }

  void packStartup(std::size_t modelFrame, ov::Tensor& startup,
                   std::vector<std::uint16_t>& packed) {
    std::array<const std::uint8_t*, 4> rgb{};
    rgb[0] = sourcePixels(modelFrame);
    packFlashLqRgb(rgb, 1U, rgbFrameBytes_, geometry_, packed.data(), lqStartupWords_);
    copyHostToRemote(startup, packed.data());
  }

  void packLqGroup(std::size_t firstModelFrame, ov::Tensor& group,
                   std::vector<std::uint16_t>& packed) {
    std::array<const std::uint8_t*, 4> rgb{};
    for (std::size_t slot = 0U; slot < 4U; ++slot)
      rgb[slot] = sourcePixels(firstModelFrame + slot);
    packFlashLqRgb(rgb, 4U, rgbFrameBytes_, geometry_, packed.data(), lqGroupWords_);
    copyHostToRemote(group, packed.data());
  }

  void prepareCall(const FlashSourceBatch& batch) {
    if (denoiser_) denoiser_->checkMemoryPressure();
    const auto call = plan_.call(batch.callIndex);
    const auto expectedModelStart = call.index == 0U
        ? call.projection.start : call.projection.start - 4U;
    require(expectedModelStart == batch.modelStart &&
                call.projection.stop == batch.modelStop,
            "source window differs from the planned call");
    require(batch.last == call.last, "source window terminal flag differs from the plan");

    std::vector<std::uint16_t> condition(conditionWords_, 0U);
    const auto firstProjection = batch.callIndex == 0U ? 1U : call.projection.start;
    {
      auto lqGroup = flashDeviceTensor(context_, ov::element::bf16,
                                       {1U, kRgbChannels, 4U, geometry_.workingHeight, geometry_.workingWidth});
      auto lqProjected = flashDeviceTensor(context_, ov::element::bf16,
                                           {1U, geometry_.spatialTokens, 1536U});
      std::vector<std::uint16_t> lqPacked(lqGroupWords_);
      for (std::size_t group = 0U; group < 4U; ++group) {
        report(batch.callIndex, 0.25 * static_cast<double>(group) / 4.0);
        packLqGroup(firstProjection + group * 4U, lqGroup, lqPacked);
        lq_->project(lqGroup, lqProjected);
        ov::Tensor conditionView(ov::element::bf16, {1U, geometry_.spatialTokens, 1536U},
                                 condition.data() + group * projectedWords_);
        lqProjected.copy_to(conditionView);
        report(batch.callIndex, 0.25 * static_cast<double>(group + 1U) / 4.0);
      }
      lq_->suspend();
    }

    auto noise = fillNoise();
    latent_ = denoiser_->run({noise.data(), noise.size()},
                              {condition.data(), condition.size()},
                              [&](double globalFraction) {
                                const auto localFraction = std::clamp(
                                    globalFraction * static_cast<double>(plan_.callCount()) -
                                        static_cast<double>(batch.callIndex),
                                    0.0, 1.0);
                                report(batch.callIndex, 0.25 + 0.5 * localFraction);
                              });
    denoiser_->suspend();
    require(latent_.size() == latentWords_, "denoiser latent extent differs from decoder contract");

    const auto decoderStop = std::min(call.latentStop, plan_.requestedLatents());
    require(decoderStop > call.latentStart, "planned call has no requested decoder parent");
    active_ = call;
    nextParent_ = call.latentStart;
  }

  std::vector<std::uint16_t> fillNoise() {
    std::vector<std::uint16_t> noise(latentWords_);
    for (std::size_t index = 0U; index < noise.size(); index += 2U) {
      const double radius = std::sqrt(-2.0 * std::log(uniformOpen(noiseSeed_)));
      const double angle = 6.283185307179586476925286766559 * uniformOpen(noiseSeed_);
      noise[index] = roundBf16(static_cast<float>(radius * std::cos(angle)));
      noise[index + 1U] = roundBf16(static_cast<float>(radius * std::sin(angle)));
    }
    return noise;
  }

  void runDecoderParent(std::size_t parent, bool keepAlive, bool alreadySignaledGpu) {
    require(active_.has_value(), "decoder parent has no active source call");
    // The first parent of a call/batch already signaled GPU handoff.
    if (!alreadySignaledGpu && parent != active_->latentStart) callBeforeGpu();
    if (denoiser_) denoiser_->checkMemoryPressure();
    std::array<const std::uint8_t*, 4> rgb{};
    for (std::size_t slot = 0U; slot < 4U; ++slot) {
      const auto raw = 4U * parent + slot;
      const auto modelFrame = raw < 3U ? 0U : raw - 3U;
      rgb[slot] = sourcePixels(modelFrame);
    }
    std::vector<std::uint16_t> decoderPackedHost(decoderPackedWords_);
    auto decoderPacked = flashDeviceTensor(context_, ov::element::bf16,
                                           {1U, 784U, geometry_.latentHeight, geometry_.latentWidth});
    packFlashDecoderParentRgb(rgb, rgbFrameBytes_, geometry_, latent_.data(),
                              latent_.size(), parent - active_->latentStart,
                              decoderPackedHost.data(), decoderPackedHost.size());
    copyHostToRemote(decoderPacked, decoderPackedHost.data());

    const auto localParent = parent - active_->latentStart;
    const auto decoderStop = std::min(active_->latentStop, plan_.requestedLatents());
    const auto parentCount = decoderStop - active_->latentStart;
    decoder_->runRgb8(decoderPacked,
                      [&](std::size_t index, std::vector<std::uint8_t>&& rgbFrame, std::size_t elements) {
                        publishRgb8(index, std::move(rgbFrame), elements);
                      },
                      [&](std::size_t completed, std::size_t total) {
                        const double fraction = total == 0U ? 1.0 :
                            (static_cast<double>(localParent) +
                             static_cast<double>(completed) / static_cast<double>(total)) /
                            static_cast<double>(parentCount);
                        report(active_->index, 0.75 + 0.25 * fraction);
                      });
    // Keep the decoder request alive across consecutive parents when Flash-only
    // or inside a bounded mixed Flash+RIFE batch; always retire at handoff/EOS.
    if (!keepAlive || parent + 1U >= decoderStop)
      decoder_->suspend();
  }

  void publishRgb8(std::size_t index, std::vector<std::uint8_t>&& rgbFrame, std::size_t elements) {
    require(elements == rgbFrameBytes_ && rgbFrame.size() == rgbFrameBytes_,
            "decoder frame extent differs from the visible RGB contract");
    require(active_.has_value() && index == publishedCount_,
            "decoder published frames out of order");
    require(ready_.size() < maxReadyFrames_, "decoder output queue exceeded bounded frame batch");

    const auto& source = source_.frame(index);
    require(source.index == publishedCount_,
            "decoder published source frames out of order");
    SourceFrame output;
    output.index = source.index;
    output.cutBefore = source.cutBefore;
    output.duplicateBefore = source.duplicateBefore;
    output.frame.width = static_cast<int>(geometry_.visibleWidth);
    output.frame.height = static_cast<int>(geometry_.visibleHeight);
    output.frame.pixels = std::move(rgbFrame);
    ready_.push_back(std::move(output));
    ++publishedCount_;
  }

  SourceFrame popReady() {
    SourceFrame result = std::move(ready_.front());
    ready_.pop_front();
    return result;
  }

  void fail() noexcept {
    failed_ = true;
    if (lq_) lq_->suspend();
    if (denoiser_) denoiser_->suspend();
    if (decoder_) decoder_->suspend();
  }

  ov::Core core_;
  ov::RemoteContext context_;
  std::filesystem::path assets_, scratch_;
  FlashMode mode_;
  const bool useHostTileHistory_;
  const bool keepDecoderAliveWithinCall_;
  const std::size_t maxParentBatch_;
  const std::size_t maxReadyFrames_;
  FlashGeometry geometry_;
  FlashDecoderPlan decoderPlan_;
  const std::size_t rgbFrameBytes_;
  const std::size_t lqStartupWords_;
  const std::size_t lqGroupWords_;
  const std::size_t projectedWords_;
  const std::size_t conditionWords_;
  const std::size_t latentWords_;
  const std::size_t decoderPackedWords_;
  flash::StreamPlan plan_;
  FlashSourceWindow source_;
  BeforeGpu beforeGpu_;
  Progress progress_;

  std::unique_ptr<FlashLqSession> lq_;
  std::unique_ptr<FlashDenoiserSession> denoiser_;
  std::unique_ptr<FlashDecoderSession> decoder_;
  std::vector<std::uint16_t> latent_;
  std::deque<SourceFrame> ready_;
  std::optional<flash::StreamCall> active_;
  std::size_t nextParent_ = 0U;
  std::uint64_t noiseSeed_ = kNoiseSeed;
  std::size_t publishedCount_ = 0U;
  double lastProgress_ = 0.0;
  bool progressStarted_ = false;
  bool failed_ = false;
};

FlashVideoController::FlashVideoController(
    ov::Core& core, ov::RemoteContext context, std::filesystem::path assets,
    std::filesystem::path scratch, FlashMode mode, FlashGeometry geometry,
    std::size_t sourceFrames, Reader reader, BeforeGpu beforeGpu, Progress progress,
    bool useHostTileHistory, bool keepDecoderAliveWithinCall, std::size_t maxParentBatch)
    : impl_(std::make_unique<Impl>(core, std::move(context), std::move(assets),
                                   std::move(scratch), mode, geometry, sourceFrames,
                                   std::move(reader), std::move(beforeGpu),
                                   std::move(progress), useHostTileHistory,
                                   keepDecoderAliveWithinCall, maxParentBatch)) {}
FlashVideoController::~FlashVideoController() = default;
FlashVideoController::FlashVideoController(FlashVideoController&&) noexcept = default;
FlashVideoController& FlashVideoController::operator=(FlashVideoController&&) noexcept = default;
std::optional<SourceFrame> FlashVideoController::next() { return impl_->next(); }

}  // namespace otc::upscale
