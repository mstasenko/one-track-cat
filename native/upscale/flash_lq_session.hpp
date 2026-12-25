#pragma once

#include "flash_geometry.hpp"
#include "flash_stage.hpp"

#include <filesystem>
#include <memory>

namespace otc::upscale {

// One causal projection stream using the authenticated structural assets
// specialized in memory for the canonical working geometry.
class FlashLqSession final {
 public:
  FlashLqSession(ov::Core& core, ov::RemoteContext context,
                 std::filesystem::path assets, FlashMode mode,
                 FlashGeometry geometry);
  ~FlashLqSession();
  FlashLqSession(FlashLqSession&&) noexcept;
  FlashLqSession& operator=(FlashLqSession&&) noexcept;
  FlashLqSession(const FlashLqSession&) = delete;
  FlashLqSession& operator=(const FlashLqSession&) = delete;

  // Startup consumes frame 0 once. Each project consumes the next four model
  // frames; StreamPlan supplies repetition/padding, not this cache owner.
  void start(const ov::Tensor& firstFrame); // BF16 [1,3,1,H,W]
  // The caller retains or consumes this complete remote root before reuse.
  void project(const ov::Tensor& fourFrames, const ov::Tensor& projected);
  // The phase controller calls this only between completed requests. It drops
  // compiled requests/checkers while retaining causal cache roots and state.
  void suspend() noexcept;

 private:
  class Impl;
  std::unique_ptr<Impl> impl_;
};

} // namespace otc::upscale
