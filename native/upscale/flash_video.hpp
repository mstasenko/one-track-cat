#pragma once

#include "flash_geometry.hpp"
#include "flash_mode.hpp"
#include "flash_source.hpp"

#include <openvino/openvino.hpp>

#include <cstddef>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>

namespace otc::upscale {

// The bounded source-rate Flash controller.  It owns only the current source
// window, one four-latent denoiser result and a bounded ready queue (up to 16
// RGB frames for a 4-parent mixed batch).
class FlashVideoController final {
 public:
  using Reader = FlashSourceWindow::Reader;
  // Called once before each new LQ/denoiser call and again only when a later
  // decoder parent follows a returned frame.  The caller can use this to
  // hand the device back from an output-clock consumer; no callback is made
  // between the LQ and denoiser phases of one call.
  using BeforeGpu = std::function<void()>;
  using Progress = std::function<void(double)>;

  FlashVideoController(ov::Core& core, ov::RemoteContext context,
                       std::filesystem::path assets,
                       std::filesystem::path scratch, FlashMode mode,
                       FlashGeometry geometry,
                       std::size_t sourceFrames, Reader reader,
                       BeforeGpu beforeGpu = {}, Progress progress = {},
                       bool useHostTileHistory = false,
                       bool keepDecoderAliveWithinCall = false,
                       std::size_t maxParentBatch = 1U);
  ~FlashVideoController();
  FlashVideoController(FlashVideoController&&) noexcept;
  FlashVideoController& operator=(FlashVideoController&&) noexcept;
  FlashVideoController(const FlashVideoController&) = delete;
  FlashVideoController& operator=(const FlashVideoController&) = delete;

  // Return the next source-rate RGB24 frame.  The result owns its pixels and
  // preserves the source index/cut flag.  Nullopt is the only normal EOS;
  // reader, callback, arithmetic, and GPU failures permanently retire this
  // controller and are rethrown on the failing/next call.
  std::optional<SourceFrame> next();

 private:
  class Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace otc::upscale
