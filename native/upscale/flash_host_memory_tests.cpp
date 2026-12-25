#include "flash_host_memory.hpp"

#include <cassert>
#include <cstdint>
#include <iostream>
#include <map>
#include <stdexcept>
#include <string>

namespace {

using otc::upscale::HostAddressSpaceLimit;
using otc::upscale::HostFileRead;
using otc::upscale::HostMemoryReader;

HostMemoryReader makeReader(std::map<std::string, HostFileRead> files,
                            HostAddressSpaceLimit asLimit = {true, true, 0U}) {
  HostMemoryReader reader;
  reader.readFile = [files = std::move(files)](const std::string& path) -> HostFileRead {
    const auto found = files.find(path);
    if (found == files.end()) return {HostFileRead::Status::notFound, {}};
    return found->second;
  };
  reader.addressSpaceLimit = [asLimit]() { return asLimit; };
  return reader;
}

HostFileRead ok(std::string content) { return {HostFileRead::Status::ok, std::move(content)}; }
HostFileRead err() { return {HostFileRead::Status::error, {}}; }

void testPolicyMathAndDowngrade() {
  using namespace otc::upscale;
  constexpr std::uint64_t GiB = 1ULL << 30U;
  constexpr std::uint64_t MiB = 1ULL << 20U;

  assert(remainingLimitBytes(100U, 40U) == 60U);
  assert(remainingLimitBytes(100U, 100U) == 0U);
  assert(remainingLimitBytes(40U, 100U) == 0U);

  assert(FlashLayerCachePolicy::chooseInitial(0U, 64ULL * GiB).tier == FlashLayerCacheTier::none);
  assert(FlashLayerCachePolicy::chooseInitial(1U, 64ULL * GiB).tier == FlashLayerCacheTier::none);
  assert(FlashLayerCachePolicy::chooseInitial(38U, 0U).tier == FlashLayerCacheTier::none);
  assert(FlashLayerCachePolicy::chooseInitial(38U, 4ULL * GiB - 1U).tier == FlashLayerCacheTier::none);
  assert(FlashLayerCachePolicy::chooseInitial(38U, 4ULL * GiB).tier == FlashLayerCacheTier::preOnly);
  assert(FlashLayerCachePolicy::chooseInitial(38U, 6ULL * GiB - 1U).tier == FlashLayerCacheTier::preOnly);
  assert(FlashLayerCachePolicy::chooseInitial(38U, 6ULL * GiB).tier == FlashLayerCacheTier::both);

  // M1: with 29/29 cached, dropping below 3 GiB triggers POST eviction first,
  // and PRE is kept if a fresh re-probe shows headroom recovered.
  const auto policy = FlashLayerCachePolicy::chooseInitial(38U, 8ULL * GiB);
  assert(!policy.exceedsBothBudget(3ULL * GiB, 29U, 29U));
  assert(policy.exceedsBothBudget(3ULL * GiB - 1U, 29U, 29U));
  assert(!policy.exceedsPreBudget(3ULL * GiB + 500ULL * MiB, 29U));
  assert(policy.exceedsPreBudget(0U, 29U));
  assert(policy.exceedsPreBudget(3ULL * GiB - 1U, 0U));
  assert(!policy.exceedsPreBudget(3ULL * GiB + 416ULL * MiB, 0U));
  assert(policy.exceedsPreBudget(3ULL * GiB + 415ULL * MiB, 0U));
}

void testInjectedMountinfoAndCgroups() {
  using namespace otc::upscale;
  constexpr std::uint64_t GiB = 1ULL << 30U;
  constexpr std::uint64_t MiB = 1ULL << 20U;

  // Live-host bug regression: unrelated nsfs mnt:[...]/net:[...] lines on Ubuntu
  // with Snap/Docker must be skipped rather than failing mountinfo parsing.
  {
    std::map<std::string, HostFileRead> files{
        {"/proc/meminfo", ok("MemAvailable:   16777216 kB\n")},
        {"/proc/self/cgroup", ok("0::/user.slice/app.scope\n")},
        {"/proc/self/mountinfo", ok(
            "2382 886 0:5 mnt:[4026533458] /run/snapd/ns/prompting-client.mnt rw - nsfs nsfs rw\n"
            "5792 34 0:5 net:[4026531833] /run/docker/netns/default rw shared:1572 - nsfs nsfs rw\n"
            "48 46 0:30 / /sys/fs/cgroup rw,nosuid - cgroup2 cgroup2 rw\n")},
        {"/sys/fs/cgroup/user.slice/app.scope/memory.max", ok("max\n")},
        {"/sys/fs/cgroup/user.slice/memory.max", ok("max\n")},
    };
    assert(probeHostMemoryHeadroomBytes(makeReader(files)) == 16ULL * GiB);
  }

  // B2 v2 subtree-only mount (cannot see ancestors above /tenant) -> fail closed.
  {
    std::map<std::string, HostFileRead> files{
        {"/proc/meminfo", ok("MemAvailable:   16777216 kB\n")},
        {"/proc/self/cgroup", ok("0::/tenant/job\n")},
        {"/proc/self/mountinfo", ok("30 1 0:25 /tenant /sys/fs/cgroup rw,nosuid - cgroup2 cgroup2 rw\n")},
        {"/sys/fs/cgroup/job/memory.max", ok("1073741824\n")},
        {"/sys/fs/cgroup/job/memory.current", ok("536870912\n")},
        {"/sys/fs/cgroup/memory.max", ok("max\n")},
    };
    assert(probeHostMemoryHeadroomBytes(makeReader(files)) == 0U);
  }

  // B2 v2 subtree mount without memory.max at depth == 0 -> fail closed even with root mount.
  {
    std::map<std::string, HostFileRead> files{
        {"/proc/meminfo", ok("MemAvailable:   16777216 kB\n")},
        {"/proc/self/cgroup", ok("0::/tenant/job\n")},
        {"/proc/self/mountinfo", ok(
            "30 1 0:25 /tenant /mnt/sub rw - cgroup2 cgroup2 rw\n"
            "31 1 0:25 / /sys/fs/cgroup rw - cgroup2 cgroup2 rw\n")},
        {"/mnt/sub/job/memory.max", ok("max\n")},
        {"/sys/fs/cgroup/tenant/job/memory.max", ok("max\n")},
        {"/sys/fs/cgroup/tenant/memory.max", ok("1073741824\n")},
        {"/sys/fs/cgroup/tenant/memory.current", ok("536870912\n")},
    };
    assert(probeHostMemoryHeadroomBytes(makeReader(files)) == 0U);
  }

  // B2 v2 nested bind mount alongside root mount must not conceal constrained parent.
  {
    std::map<std::string, HostFileRead> files{
        {"/proc/meminfo", ok("MemAvailable:   16777216 kB\n")},
        {"/proc/self/cgroup", ok("0::/tenant/job\n")},
        {"/proc/self/mountinfo", ok(
            "30 1 0:25 /tenant /mnt/sub rw - cgroup2 cgroup2 rw\n"
            "31 1 0:25 / /sys/fs/cgroup rw - cgroup2 cgroup2 rw\n")},
        {"/mnt/sub/job/memory.max", ok("max\n")},
        {"/mnt/sub/memory.max", ok("max\n")},
        {"/sys/fs/cgroup/tenant/job/memory.max", ok("max\n")},
        {"/sys/fs/cgroup/tenant/memory.max", ok("1073741824\n")},
        {"/sys/fs/cgroup/tenant/memory.current", ok("536870912\n")},
    };
    assert(probeHostMemoryHeadroomBytes(makeReader(files)) == 512ULL * MiB);
  }

  // B2 v2 tighter ancestor wins.
  {
    std::map<std::string, HostFileRead> files{
        {"/proc/meminfo", ok("MemAvailable:   16777216 kB\n")},
        {"/proc/self/cgroup", ok("0::/a/b\n")},
        {"/proc/self/mountinfo", ok("30 1 0:25 / /sys/fs/cgroup rw - cgroup2 cgroup2 rw\n")},
        {"/sys/fs/cgroup/a/b/memory.max", ok("4294967296\n")},
        {"/sys/fs/cgroup/a/b/memory.current", ok("0\n")},
        {"/sys/fs/cgroup/a/memory.max", ok("1073741824\n")},
        {"/sys/fs/cgroup/a/memory.current", ok("805306368\n")},
    };
    assert(probeHostMemoryHeadroomBytes(makeReader(files)) == 256ULL * MiB);
  }

  // B2 v1 co-mounted controller ("cpu,memory") at nonstandard mount path with octal space escape.
  {
    std::map<std::string, HostFileRead> files{
        {"/proc/meminfo", ok("MemAvailable:   16777216 kB\n")},
        {"/proc/self/cgroup", ok("7:cpu,memory:/jobs/a\n")},
        {"/proc/self/mountinfo", ok("40 1 0:28 / /mnt/cg\\040mem rw - cgroup cgroup rw,cpu,memory\n")},
        {"/mnt/cg mem/jobs/a/memory.limit_in_bytes", ok("2147483648\n")},
        {"/mnt/cg mem/jobs/a/memory.usage_in_bytes", ok("1073741824\n")},
        {"/mnt/cg mem/jobs/memory.limit_in_bytes", ok("9223372036854771712\n")},
        {"/mnt/cg mem/memory.limit_in_bytes", ok("9223372036854771712\n")},
    };
    assert(probeHostMemoryHeadroomBytes(makeReader(files)) == 1ULL * GiB);
  }

  // B2 fail-closed cases: missing membership, escaping '..', unreadable limit, bad unit, trailing junk,
  // failed getrlimit, throwing reader (B3).
  auto baseFiles = std::map<std::string, HostFileRead>{
      {"/proc/meminfo", ok("MemAvailable:   8388608 kB\n")},
      {"/proc/self/cgroup", ok("0::/job\n")},
      {"/proc/self/mountinfo", ok("30 1 0:25 / /sys/fs/cgroup rw - cgroup2 cgroup2 rw\n")},
      {"/sys/fs/cgroup/job/memory.max", ok("max\n")},
  };
  assert(probeHostMemoryHeadroomBytes(makeReader(baseFiles)) == 8ULL * GiB);

  {
    auto bad = baseFiles;
    bad["/proc/meminfo"] = ok("MemAvailable:   8388608\n"); // missing kB
    assert(probeHostMemoryHeadroomBytes(makeReader(bad)) == 0U);
    bad["/proc/meminfo"] = ok("MemAvailable:   8388608 kB extra\n");
    assert(probeHostMemoryHeadroomBytes(makeReader(bad)) == 0U);
    bad["/proc/meminfo"] = ok("MemAvailable:   99999999999999999999 kB\n");
    assert(probeHostMemoryHeadroomBytes(makeReader(bad)) == 0U);
  }
  {
    auto bad = baseFiles;
    bad["/proc/self/cgroup"] = ok("0::/../escape\n");
    assert(probeHostMemoryHeadroomBytes(makeReader(bad)) == 0U);
    bad["/proc/self/cgroup"] = err();
    assert(probeHostMemoryHeadroomBytes(makeReader(bad)) == 0U);
  }
  {
    auto bad = baseFiles;
    bad["/sys/fs/cgroup/job/memory.max"] = err();
    assert(probeHostMemoryHeadroomBytes(makeReader(bad)) == 0U);
    bad.erase("/sys/fs/cgroup/job/memory.max");
    // Missing memory.max at non-root without subtree_control proof -> fail closed.
    assert(probeHostMemoryHeadroomBytes(makeReader(bad)) == 0U);
    bad["/sys/fs/cgroup/cgroup.subtree_control"] = ok("pids io\n");
    assert(probeHostMemoryHeadroomBytes(makeReader(bad)) == 8ULL * GiB);
    bad["/sys/fs/cgroup/cgroup.subtree_control"] = ok("memory pids\n");
    assert(probeHostMemoryHeadroomBytes(makeReader(bad)) == 0U);
  }
  // Finite RLIMIT_AS vs VmSize and failed getrlimit.
  {
    auto withStatus = baseFiles;
    withStatus["/proc/self/status"] = ok("VmSize:\t 1048576 kB\n");
    assert(probeHostMemoryHeadroomBytes(makeReader(withStatus, {true, false, 3ULL * GiB})) == 2ULL * GiB);
    assert(probeHostMemoryHeadroomBytes(makeReader(withStatus, {false, false, 0U})) == 0U);
    withStatus["/proc/self/status"] = ok("VmSize:\t 1048576 MB\n");
    assert(probeHostMemoryHeadroomBytes(makeReader(withStatus, {true, false, 3ULL * GiB})) == 0U);
  }
  // B3: throwing reader never terminates noexcept wrapper.
  {
    HostMemoryReader throwing;
    throwing.readFile = [](const std::string&) -> HostFileRead { throw std::bad_alloc{}; };
    throwing.addressSpaceLimit = []() -> HostAddressSpaceLimit { return {true, true, 0U}; };
    assert(probeHostMemoryHeadroomBytes(throwing) == 0U);
  }
}

}  // namespace

int main() {
  testPolicyMathAndDowngrade();
  testInjectedMountinfoAndCgroups();
  const auto live = otc::upscale::probeHostMemoryHeadroomBytes();
#if defined(__linux__)
  assert(live > 0U);
#endif
  std::cout << "flash_host_memory=pass live_headroom_bytes=" << live << '\n';
  return 0;
}
