#pragma once

#include "flash_stage.hpp"

#include <exception>
#include <filesystem>
#include <memory>

namespace otc::upscale {

// Distinct failure raised only when acquiring/allocating the verified host
// ModelOwnedIr owner fails with std::bad_alloc (never for device binds/uploads).
struct FlashOwnerAllocError final : std::exception {
  const char* what() const noexcept override {
    return "FlashVSR+ layer owner allocation failed";
  }
};

// Internal fixed 4096-row ABI; complete roots in the admitted shared context.
struct FlashPreInputs {
  ov::Tensor x, tMod, ropeCos, ropeSin;
};
struct FlashPreOutputs {
  ov::Tensor gateMsa, shiftMlp, scaleMlp, gateMlp;
  ov::Tensor qPooled, kPooled, qDevice0, qDevice1, kDevice, vDevice;
};

class FlashPreSession final {
 public:
  // Core/context admission belongs to the pipeline, just as for POST.
  FlashPreSession(ov::Core& core, ov::RemoteContext context,
                  std::filesystem::path assets, FlashMode mode);
  ~FlashPreSession();
  FlashPreSession(FlashPreSession&&) noexcept;
  FlashPreSession& operator=(FlashPreSession&&) noexcept;
  FlashPreSession(const FlashPreSession&) = delete;
  FlashPreSession& operator=(const FlashPreSession&) = delete;

  // Bounded in-RAM verified owner retention for multi-call streams. Disabled
  // by default so callers retain streaming behavior unless memory admits it.
  void setLayerRetention(bool retain) noexcept;
  void clearLayerCache() noexcept;
  std::size_t cachedExtraLayerCount() const noexcept;
  std::size_t cacheHits() const noexcept;
  std::size_t diskReads() const noexcept;
  std::size_t uploads() const noexcept;
  // Authenticated nine-weight upload. A failed bind leaves the bank invalid.
  void bindLayer(std::size_t layer);
  // Checks the two host-side finite flags before returning GPU activations.
  void run(const FlashPreInputs& inputs, const FlashPreOutputs& outputs);
  // The phase controller calls this only between completed requests.
  void suspend() noexcept;

 private:
  class Impl;
  std::unique_ptr<Impl> impl_;
};

} // namespace otc::upscale
