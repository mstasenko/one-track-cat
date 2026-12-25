#include "flash_host_memory.hpp"

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <filesystem>
#include <fstream>
#include <limits>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

#if defined(__linux__)
#include <sys/resource.h>
#endif

namespace otc::upscale {
namespace {

std::uint64_t remainingCharge(std::uint64_t totalBudget, std::size_t cachedExtras) noexcept {
  const auto capped = std::min(cachedExtras, kFlashExtraLayerCount);
  const auto missing = kFlashExtraLayerCount - capped;
  if (missing == 0U) return 0U;
  return (totalBudget * static_cast<std::uint64_t>(missing) + kFlashExtraLayerCount - 1U) /
         kFlashExtraLayerCount;
}

std::string_view trimSpaces(std::string_view text) noexcept {
  while (!text.empty() && std::isspace(static_cast<unsigned char>(text.front())))
    text.remove_prefix(1U);
  while (!text.empty() && std::isspace(static_cast<unsigned char>(text.back())))
    text.remove_suffix(1U);
  return text;
}

bool parseUnsigned(std::string_view text, std::uint64_t& value) noexcept {
  text = trimSpaces(text);
  if (text.empty()) return false;
  std::uint64_t parsed = 0U;
  for (const char ch : text) {
    if (ch < '0' || ch > '9') return false;
    const auto digit = static_cast<std::uint64_t>(ch - '0');
    if (parsed > (std::numeric_limits<std::uint64_t>::max() - digit) / 10U)
      return false;
    parsed = parsed * 10U + digit;
  }
  value = parsed;
  return true;
}

bool parseSingleUnsignedFile(const HostFileRead& file, std::uint64_t& value) noexcept {
  return file.status == HostFileRead::Status::ok && parseUnsigned(file.content, value);
}

HostFileRead readSystemFile(const std::string& path) {
  errno = 0;
  std::ifstream input(path, std::ios::binary);
  if (!input.is_open()) {
    return {errno == ENOENT ? HostFileRead::Status::notFound : HostFileRead::Status::error, {}};
  }
  std::string content;
  char buffer[4096];
  while (input.read(buffer, sizeof(buffer)) || input.gcount() > 0) {
    content.append(buffer, static_cast<std::size_t>(input.gcount()));
    if (content.size() > (4U << 20U)) return {HostFileRead::Status::error, {}};
  }
  if (input.bad() || !input.eof()) return {HostFileRead::Status::error, {}};
  return {HostFileRead::Status::ok, std::move(content)};
}

HostAddressSpaceLimit readSystemAddressSpaceLimit() {
#if defined(__linux__)
  struct rlimit asLimit {};
  if (getrlimit(RLIMIT_AS, &asLimit) != 0) return {false, false, 0U};
  if (asLimit.rlim_cur == RLIM_INFINITY) return {true, true, 0U};
  return {true, false, static_cast<std::uint64_t>(asLimit.rlim_cur)};
#else
  return {false, false, 0U};
#endif
}

// Requires exact "<key><spaces><unsigned><spaces>kB<optional trailing spaces>".
bool parseExactProcKbLine(std::string_view content, std::string_view key, std::uint64_t& bytes) {
  std::istringstream lines{std::string(content)};
  std::string line;
  bool found = false;
  while (std::getline(lines, line)) {
    if (line.rfind(key, 0U) != 0U) continue;
    if (found) return false;
    std::string_view rest = trimSpaces(std::string_view(line).substr(key.size()));
    const auto sep = rest.find_first_of(" \t");
    if (sep == std::string_view::npos) return false;
    const auto numberPart = rest.substr(0U, sep);
    const auto unitPart = trimSpaces(rest.substr(sep));
    if (unitPart != "kB") return false;
    std::uint64_t kb = 0U;
    if (!parseUnsigned(numberPart, kb)) return false;
    if (kb > std::numeric_limits<std::uint64_t>::max() / 1024ULL) return false;
    bytes = kb * 1024ULL;
    found = true;
  }
  return found;
}

bool decodeMountinfoPath(std::string_view encoded, std::string& decoded) {
  decoded.clear();
  decoded.reserve(encoded.size());
  for (std::size_t i = 0U; i < encoded.size(); ++i) {
    if (encoded[i] != '\\') {
      decoded.push_back(encoded[i]);
      continue;
    }
    if (i + 3U >= encoded.size()) return false;
    unsigned int value = 0U;
    for (std::size_t j = 1U; j <= 3U; ++j) {
      const char ch = encoded[i + j];
      if (ch < '0' || ch > '7') return false;
      value = (value << 3U) | static_cast<unsigned int>(ch - '0');
    }
    if (value == 0U || value > 255U) return false;
    decoded.push_back(static_cast<char>(value));
    i += 3U;
  }
  return !decoded.empty() && decoded.front() == '/';
}

std::optional<std::vector<std::string>> splitSafeAbsSegments(std::string_view path) {
  if (path.empty() || path.front() != '/') return std::nullopt;
  std::vector<std::string> segments;
  std::size_t pos = 0U;
  while (pos < path.size()) {
    while (pos < path.size() && path[pos] == '/') ++pos;
    if (pos == path.size()) break;
    const auto end = path.find('/', pos);
    const auto part = path.substr(pos, end == std::string_view::npos ? path.size() - pos : end - pos);
    if (part == "." || part == "..") return std::nullopt;
    segments.emplace_back(part);
    pos = end == std::string_view::npos ? path.size() : end;
  }
  return segments;
}

struct MountInfoEntry final {
  std::string root;
  std::string mountPoint;
  std::string fsType;
  std::vector<std::string> superOptions;
  std::vector<std::string> rootSegments;
  std::vector<std::string> mountSegments;
};

std::vector<std::string> splitComma(std::string_view text) {
  std::vector<std::string> out;
  std::size_t pos = 0U;
  while (pos <= text.size()) {
    const auto comma = text.find(',', pos);
    const auto part = text.substr(pos, comma == std::string_view::npos ? text.size() - pos : comma - pos);
    if (!part.empty()) out.emplace_back(part);
    if (comma == std::string_view::npos) break;
    pos = comma + 1U;
  }
  return out;
}

bool parseMountinfo(std::string_view content, std::vector<MountInfoEntry>& entries) {
  std::istringstream lines{std::string(content)};
  std::string line;
  while (std::getline(lines, line)) {
    if (line.empty()) continue;
    std::istringstream tokens(line);
    std::vector<std::string> fields;
    std::string tok;
    while (tokens >> tok) fields.push_back(std::move(tok));
    const auto dash = std::find(fields.begin(), fields.end(), "-");
    if (dash == fields.end() || static_cast<std::size_t>(dash - fields.begin()) < 6U ||
        static_cast<std::size_t>(fields.end() - dash) < 4U)
      continue;
    const auto& fsType = *(dash + 1);
    // Skip unrelated mounts (e.g. nsfs mnt:[...]/net:[...] on Ubuntu/Snap/Docker)
    // before validating cgroup root/mount paths.
    if (fsType != "cgroup" && fsType != "cgroup2") continue;
    MountInfoEntry entry;
    if (!decodeMountinfoPath(fields[3], entry.root) ||
        !decodeMountinfoPath(fields[4], entry.mountPoint))
      return false;
    const auto rootSegs = splitSafeAbsSegments(entry.root);
    const auto mountSegs = splitSafeAbsSegments(entry.mountPoint);
    if (!rootSegs || !mountSegs) return false;
    entry.rootSegments = *rootSegs;
    entry.mountSegments = *mountSegs;
    entry.fsType = fsType;
    entry.superOptions = splitComma(*(dash + 3));
    entries.push_back(std::move(entry));
  }
  return !entries.empty();
}

std::optional<std::vector<std::string>> relativeToRoot(
    const std::vector<std::string>& rootSegs,
    const std::vector<std::string>& pathSegs) {
  if (pathSegs.size() < rootSegs.size()) return std::nullopt;
  for (std::size_t i = 0U; i < rootSegs.size(); ++i) {
    if (rootSegs[i] != pathSegs[i]) return std::nullopt;
  }
  return std::vector<std::string>(pathSegs.begin() + static_cast<std::ptrdiff_t>(rootSegs.size()),
                                  pathSegs.end());
}

std::string joinSegments(const std::vector<std::string>& base,
                         const std::vector<std::string>& suffix,
                         std::size_t suffixLen) {
  std::string out;
  for (const auto& s : base) { out.push_back('/'); out.append(s); }
  for (std::size_t i = 0U; i < suffixLen; ++i) { out.push_back('/'); out.append(suffix[i]); }
  return out.empty() ? std::string("/") : out;
}

bool hasToken(const std::vector<std::string>& tokens, std::string_view wanted) noexcept {
  return std::find(tokens.begin(), tokens.end(), wanted) != tokens.end();
}

bool hasSpaceSeparatedToken(std::string_view content, std::string_view wanted) {
  std::istringstream tokens{std::string(content)};
  std::string tok;
  while (tokens >> tok) {
    if (tok == wanted) return true;
  }
  return false;
}

bool tightenCgroupV2(const HostMemoryReader& reader,
                     const std::vector<MountInfoEntry>& mounts,
                     std::string_view cgroupPath,
                     std::uint64_t& headroom) {
  const auto pathSegs = splitSafeAbsSegments(cgroupPath);
  if (!pathSegs) return false;
  std::size_t matched = 0U;
  bool sawRootMount = false;
  for (const auto& mount : mounts) {
    if (mount.fsType != "cgroup2") continue;
    const auto suffix = relativeToRoot(mount.rootSegments, *pathSegs);
    if (!suffix) continue;
    ++matched;
    const bool isTrueRoot = mount.rootSegments.empty();
    if (isTrueRoot) sawRootMount = true;
    for (std::size_t depth = suffix->size() + 1U; depth-- > 0U;) {
      const auto dir = joinSegments(mount.mountSegments, *suffix, depth);
      const auto maxFile = reader.readFile(dir + "/memory.max");
      if (maxFile.status == HostFileRead::Status::error) return false;
      if (maxFile.status == HostFileRead::Status::notFound) {
        if (depth == 0U && isTrueRoot) break;
        if (depth == 0U) return false;
        const auto parentDir = joinSegments(mount.mountSegments, *suffix, depth - 1U);
        const auto control = reader.readFile(parentDir + "/cgroup.subtree_control");
        if (control.status != HostFileRead::Status::ok ||
            hasSpaceSeparatedToken(control.content, "memory"))
          return false;
        continue;
      }
      const auto trimmed = trimSpaces(maxFile.content);
      if (trimmed == "max") continue;
      std::uint64_t limit = 0U;
      std::uint64_t used = 0U;
      if (!parseUnsigned(trimmed, limit) ||
          !parseSingleUnsignedFile(reader.readFile(dir + "/memory.current"), used))
        return false;
      headroom = std::min(headroom, remainingLimitBytes(limit, used));
    }
  }
  return matched > 0U && sawRootMount;
}

bool tightenCgroupV1(const HostMemoryReader& reader,
                     const std::vector<MountInfoEntry>& mounts,
                     std::string_view cgroupPath,
                     std::uint64_t& headroom) {
  const auto pathSegs = splitSafeAbsSegments(cgroupPath);
  if (!pathSegs) return false;
  std::size_t matched = 0U;
  bool sawRootMount = false;
  for (const auto& mount : mounts) {
    if (mount.fsType != "cgroup" || !hasToken(mount.superOptions, "memory")) continue;
    const auto suffix = relativeToRoot(mount.rootSegments, *pathSegs);
    if (!suffix) continue;
    ++matched;
    if (mount.rootSegments.empty()) sawRootMount = true;
    for (std::size_t depth = suffix->size() + 1U; depth-- > 0U;) {
      const auto dir = joinSegments(mount.mountSegments, *suffix, depth);
      std::uint64_t limit = 0U;
      if (!parseSingleUnsignedFile(reader.readFile(dir + "/memory.limit_in_bytes"), limit))
        return false;
      // Kernel cgroup v1 reports near-LONG_MAX when no finite limit is configured.
      if (limit >= (1ULL << 60U)) continue;
      std::uint64_t used = 0U;
      if (!parseSingleUnsignedFile(reader.readFile(dir + "/memory.usage_in_bytes"), used))
        return false;
      headroom = std::min(headroom, remainingLimitBytes(limit, used));
    }
  }
  return matched > 0U && sawRootMount;
}

std::uint64_t probeHostMemoryHeadroomImpl(const HostMemoryReader& reader) {
  if (!reader.readFile || !reader.addressSpaceLimit) return 0U;
  const auto meminfo = reader.readFile("/proc/meminfo");
  std::uint64_t headroom = 0U;
  if (meminfo.status != HostFileRead::Status::ok ||
      !parseExactProcKbLine(meminfo.content, "MemAvailable:", headroom))
    return 0U;

  const auto cgroupFile = reader.readFile("/proc/self/cgroup");
  if (cgroupFile.status != HostFileRead::Status::ok || cgroupFile.content.empty())
    return 0U;
  const auto mountFile = reader.readFile("/proc/self/mountinfo");
  if (mountFile.status != HostFileRead::Status::ok) return 0U;
  std::vector<MountInfoEntry> mounts;
  if (!parseMountinfo(mountFile.content, mounts)) return 0U;

  std::istringstream lines{cgroupFile.content};
  std::string line;
  std::size_t records = 0U;
  while (std::getline(lines, line)) {
    if (line.empty()) continue;
    ++records;
    const auto first = line.find(':');
    const auto second = first == std::string::npos ? std::string::npos : line.find(':', first + 1U);
    if (first == std::string::npos || second == std::string::npos) return 0U;
    const auto controllers = std::string_view(line).substr(first + 1U, second - first - 1U);
    const auto path = std::string_view(line).substr(second + 1U);
    if (controllers.empty()) {
      if (!tightenCgroupV2(reader, mounts, path, headroom)) return 0U;
    } else if (hasToken(splitComma(controllers), "memory")) {
      if (!tightenCgroupV1(reader, mounts, path, headroom)) return 0U;
    }
  }
  if (records == 0U) return 0U;

  const auto asLimit = reader.addressSpaceLimit();
  if (!asLimit.ok) return 0U;
  if (!asLimit.unlimited) {
    const auto status = reader.readFile("/proc/self/status");
    std::uint64_t vmBytes = 0U;
    if (status.status != HostFileRead::Status::ok ||
        !parseExactProcKbLine(status.content, "VmSize:", vmBytes))
      return 0U;
    headroom = std::min(headroom, remainingLimitBytes(asLimit.bytes, vmBytes));
  }
  return headroom;
}

}  // namespace

std::uint64_t remainingLimitBytes(std::uint64_t limit, std::uint64_t used) noexcept {
  return limit > used ? limit - used : 0U;
}

std::uint64_t probeHostMemoryHeadroomBytes(const HostMemoryReader& reader) noexcept {
  try {
    return probeHostMemoryHeadroomImpl(reader);
  } catch (...) {
    return 0U;
  }
}

std::uint64_t probeHostMemoryHeadroomBytes() noexcept {
#if !defined(__linux__)
  return 0U;
#else
  try {
    HostMemoryReader reader;
    reader.readFile = readSystemFile;
    reader.addressSpaceLimit = readSystemAddressSpaceLimit;
    return probeHostMemoryHeadroomImpl(reader);
  } catch (...) {
    return 0U;
  }
#endif
}

FlashLayerCachePolicy FlashLayerCachePolicy::chooseInitial(
    std::size_t callCount, std::uint64_t headroomBytes) noexcept {
  if (callCount <= 1U) return {FlashLayerCacheTier::none};
  if (headroomBytes >= kFlashBothMinFreeBytes &&
      headroomBytes >= kFlashBothExtraBudgetBytes + kFlashHostCacheReserveBytes)
    return {FlashLayerCacheTier::both};
  if (headroomBytes >= kFlashPreOnlyMinFreeBytes &&
      headroomBytes >= kFlashPreExtraBudgetBytes + kFlashHostCacheReserveBytes)
    return {FlashLayerCacheTier::preOnly};
  return {FlashLayerCacheTier::none};
}

std::uint64_t FlashLayerCachePolicy::remainingPreChargeBytes(std::size_t preCachedExtras) noexcept {
  return remainingCharge(kFlashPreExtraBudgetBytes, preCachedExtras);
}

std::uint64_t FlashLayerCachePolicy::remainingPostChargeBytes(std::size_t postCachedExtras) noexcept {
  return remainingCharge(kFlashPostExtraBudgetBytes, postCachedExtras);
}

bool FlashLayerCachePolicy::exceedsBothBudget(std::uint64_t headroomBytes,
                                              std::size_t preCachedExtras,
                                              std::size_t postCachedExtras) const noexcept {
  if (tier != FlashLayerCacheTier::both) return false;
  if (headroomBytes == 0U) return true;
  const auto remaining = remainingPreChargeBytes(preCachedExtras) +
                         remainingPostChargeBytes(postCachedExtras);
  return headroomBytes < remaining + kFlashHostCacheReserveBytes;
}

bool FlashLayerCachePolicy::exceedsPreBudget(std::uint64_t headroomBytes,
                                             std::size_t preCachedExtras) const noexcept {
  if (tier == FlashLayerCacheTier::none) return false;
  if (headroomBytes == 0U) return true;
  return headroomBytes < remainingPreChargeBytes(preCachedExtras) + kFlashHostCacheReserveBytes;
}

}  // namespace otc::upscale
