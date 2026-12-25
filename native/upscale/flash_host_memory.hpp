#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>

namespace otc::upscale {

inline constexpr std::size_t kFlashExtraLayerCount = 29U;
inline constexpr std::uint64_t kFlashPreExtraBudgetBytes = 416ULL << 20U;
inline constexpr std::uint64_t kFlashPostExtraBudgetBytes = 1952ULL << 20U;
inline constexpr std::uint64_t kFlashBothExtraBudgetBytes =
    kFlashPreExtraBudgetBytes + kFlashPostExtraBudgetBytes;
inline constexpr std::uint64_t kFlashHostCacheReserveBytes = 3ULL << 30U;
inline constexpr std::uint64_t kFlashPreOnlyMinFreeBytes = 4ULL << 30U;
inline constexpr std::uint64_t kFlashBothMinFreeBytes = 6ULL << 30U;

struct HostFileRead final {
  enum class Status { ok, notFound, error };
  Status status = Status::error;
  std::string content;
};

struct HostAddressSpaceLimit final {
  bool ok = false;
  bool unlimited = false;
  std::uint64_t bytes = 0U;
};

struct HostMemoryReader final {
  std::function<HostFileRead(const std::string&)> readFile;
  std::function<HostAddressSpaceLimit()> addressSpaceLimit;
};

// Conservative remaining Linux host headroom in bytes, taking the minimum of
// MemAvailable, any finite cgroup v1/v2 ancestor memory limits minus usage
// resolved via /proc/self/mountinfo, and any finite RLIMIT_AS minus VmSize.
// Never throws; returns 0 on unknown/unreadable/ambiguous/overflow/non-Linux.
std::uint64_t probeHostMemoryHeadroomBytes() noexcept;

// Injectable variant used by unit tests (never throws).
std::uint64_t probeHostMemoryHeadroomBytes(const HostMemoryReader& reader) noexcept;

enum class FlashLayerCacheTier { none, preOnly, both };

struct FlashLayerCachePolicy final {
  FlashLayerCacheTier tier = FlashLayerCacheTier::none;

  bool retainPre() const noexcept { return tier != FlashLayerCacheTier::none; }
  bool retainPost() const noexcept { return tier == FlashLayerCacheTier::both; }

  static FlashLayerCachePolicy chooseInitial(std::size_t callCount,
                                             std::uint64_t headroomBytes) noexcept;

  static std::uint64_t remainingPreChargeBytes(std::size_t preCachedExtras) noexcept;
  static std::uint64_t remainingPostChargeBytes(std::size_t postCachedExtras) noexcept;

  bool exceedsBothBudget(std::uint64_t headroomBytes,
                         std::size_t preCachedExtras,
                         std::size_t postCachedExtras) const noexcept;
  bool exceedsPreBudget(std::uint64_t headroomBytes,
                        std::size_t preCachedExtras) const noexcept;
};

// Pure helper for testing cgroup ancestor and address-space limit math.
std::uint64_t remainingLimitBytes(std::uint64_t limit, std::uint64_t used) noexcept;

}  // namespace otc::upscale
