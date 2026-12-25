#include "flash_mask.hpp"

#include <algorithm>
#include <cassert>
#include <cfenv>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <limits>
#include <stdexcept>
#include <vector>

#if defined(__x86_64__) || defined(_M_X64)
#include <immintrin.h>
#endif

namespace {

using otc::upscale::fillFlashDirectOrderedIds;
using otc::upscale::FlashMaskConfig;
using otc::upscale::FlashMaskLayout;
using otc::upscale::packFlashOrderedIds;
using otc::upscale::tryPrepareFlashDirectIds;

void expectFailure(const std::function<void()>& action) {
  bool failed = false;
  try {
    action();
  } catch (const std::exception&) {
    failed = true;
  }
  assert(failed);
}

FlashMaskConfig baseConfig() {
  FlashMaskConfig config;
  config.temporalWindows = 2U;
  config.spatialRows = 2U;
  config.spatialCols = 2U;
  config.cacheTemporalGroups = 0U;
  config.topk = 1U;
  config.temporalBlockSize = 2U;
  return config;
}

std::vector<float> pooled(std::size_t heads,
                          std::size_t blocks,
                          float value = 0.0F) {
  return std::vector<float>(heads * blocks * 128U, value);
}

void testNonSparseCandidateAndRetention() {
  auto q = pooled(1U, 8U);
  auto k = pooled(1U, 8U);
  auto config = baseConfig();
  config.isSparse = false;
  config.localRange = 1U;
  const FlashMaskLayout result =
      otc::upscale::buildFlashMaskLayout(q.data(), 1U, 8U, k.data(), 1U, 8U, config);
  assert(result.blockMask.size() == 64U);
  for (const auto value : result.blockMask) assert(value == 1U || value == 0U);
  for (std::size_t query = 0U; query < 8U; ++query) {
    const std::size_t spatial = query % 4U;
    for (std::size_t key = 0U; key < 8U; ++key)
      assert(result.blockMask[query * 8U + key] ==
             static_cast<std::uint8_t>(key % 4U == spatial));
  }
  assert(result.retainedKeyBlocks == 4U);
  assert((result.cacheIndices == std::vector<std::int32_t>{4, 5, 6, 7}));
}

void testStrictTiesAndEmptyRepair() {
  auto q = pooled(1U, 8U);
  auto k = pooled(1U, 8U);
  auto config = baseConfig();
  config.localRange = 1U;
  config.topk = 1U;
  const auto result =
      otc::upscale::buildFlashMaskLayout(q.data(), 1U, 8U, k.data(), 1U, 8U, config);
  // All candidate weights tie at the threshold. Strict '>' selects none and
  // the source's empty-row repair keeps the first candidate only.
  for (std::size_t query = 0U; query < 8U; ++query) {
    const std::size_t first = query % 4U;
    for (std::size_t key = 0U; key < 8U; ++key)
      assert(result.blockMask[query * 8U + key] ==
             static_cast<std::uint8_t>(key == first));
  }
}

void testShortcutWithExtremeFiniteValues() {
  auto q = pooled(1U, 8U, 1.0e10F);
  auto k = pooled(1U, 8U, -1.0e10F);
  auto config = baseConfig();
  config.localRange = 1U;
  config.topk = 16U;
  const auto result =
      otc::upscale::buildFlashMaskLayout(q.data(), 1U, 8U, k.data(), 1U, 8U, config);
  // Candidate count is two per row and topk reaches it; the finite score-bound
  // shortcut must select the complete candidate relation despite underflow.
  for (std::size_t query = 0U; query < 8U; ++query) {
    for (std::size_t key = 0U; key < 8U; ++key)
      assert(result.blockMask[query * 8U + key] ==
             static_cast<std::uint8_t>(key % 4U == query % 4U));
  }
}

void testRetentionAndHeadBroadcast() {
  auto q = pooled(2U, 4U, 0.25F);
  auto k = pooled(2U, 6U, -0.5F);
  auto config = baseConfig();
  config.temporalWindows = 2U;
  config.spatialRows = 1U;
  config.spatialCols = 2U;
  config.cacheTemporalGroups = 3U;
  config.localRange.reset();
  config.topk.reset();
  config.topkRatio = 0.0;
  const auto result =
      otc::upscale::buildFlashMaskLayout(q.data(), 2U, 4U, k.data(), 2U, 6U, config);
  assert(result.retainedKeyBlocks == 6U);
  assert((result.cacheIndices == std::vector<std::int32_t>{0, 1, 2, 3, 4, 5,
                                                            0, 1, 2, 3, 4, 5}));
  assert(result.blockMask.size() == 2U * 4U * 6U);
}

void testInvalidInputs() {
  auto q = pooled(1U, 8U);
  auto k = pooled(1U, 8U);
  auto config = baseConfig();
  expectFailure([&] {
    (void)otc::upscale::buildFlashMaskLayout(nullptr, 1U, 8U, k.data(), 1U, 8U, config);
  });
  expectFailure([&] {
    (void)otc::upscale::buildFlashMaskLayout(
        q.data(), 1U, 8U, nullptr, 1U,
        static_cast<std::size_t>(std::numeric_limits<std::int32_t>::max()) + 1U,
        config);
  });
  expectFailure([&] {
    (void)otc::upscale::buildFlashMaskLayout(q.data(), 1U, 8U, k.data(), 2U, 8U, config);
  });
  q[11] = std::numeric_limits<float>::quiet_NaN();
  expectFailure([&] {
    (void)otc::upscale::buildFlashMaskLayout(q.data(), 1U, 8U, k.data(), 1U, 8U, config);
  });
  q[11] = 0.0F;
  config.localRange = 0U;
  expectFailure([&] {
    (void)otc::upscale::buildFlashMaskLayout(q.data(), 1U, 8U, k.data(), 1U, 8U, config);
  });
  config.localRange = std::numeric_limits<std::size_t>::max();
  config.isSparse = false;
  const auto hugeRange =
      otc::upscale::buildFlashMaskLayout(q.data(), 1U, 8U, k.data(), 1U, 8U, config);
  for (const auto value : hugeRange.blockMask) assert(value == 1U);
  config.isSparse = true;
  config.localRange.reset();
  config.topk.reset();
  config.topkRatio = -1.0;
  expectFailure([&] {
    (void)otc::upscale::buildFlashMaskLayout(q.data(), 1U, 8U, k.data(), 1U, 8U, config);
  });
  config.topkRatio = std::numeric_limits<double>::quiet_NaN();
  expectFailure([&] {
    (void)otc::upscale::buildFlashMaskLayout(q.data(), 1U, 8U, k.data(), 1U, 8U, config);
  });
  config.topkRatio = 2.5;
  config.temporalBlockSize = 3U;
  expectFailure([&] {
    (void)otc::upscale::buildFlashMaskLayout(q.data(), 1U, 8U, k.data(), 1U, 8U, config);
  });
  config.temporalBlockSize = 2U;
  config.spatialRows = 3U;
  expectFailure([&] {
    (void)otc::upscale::buildFlashMaskLayout(q.data(), 1U, 8U, k.data(), 1U, 8U, config);
  });
  q = pooled(1U, 8U, std::numeric_limits<float>::max());
  k = pooled(1U, 8U, std::numeric_limits<float>::max());
  config.spatialRows = 2U;
  expectFailure([&] {
    (void)otc::upscale::buildFlashMaskLayout(q.data(), 1U, 8U, k.data(), 1U, 8U, config);
  });
}

void testOrderedIds() {
  const std::vector<std::uint8_t> mask{
      0, 1, 0, 0, 1, 0,
      1, 0, 1, 0, 0, 1,
      0, 0, 0, 1, 0, 0,
      0, 0, 0, 0, 0, 0,
      1, 0, 0, 1, 0, 0,
      0, 1, 0, 0, 0, 1,
  };
  const auto packed = packFlashOrderedIds(mask, 2U, 3U, 6U, 6U);
  assert((packed == std::vector<std::int32_t>{
      1, 4, -1, -1, -1, -1,
      0, 2, 5, -1, -1, -1,
      3, -1, -1, -1, -1, -1,
      -1, -1, -1, -1, -1, -1,
      0, 3, -1, -1, -1, -1,
      1, 5, -1, -1, -1, -1,
  }));

  // Logical rows and their zero-padded physical equivalents produce the
  // identical ordered prefix/-1 suffix, including empty and full prefixes.
  for (const std::size_t capacity : {7U, 2550U}) {
    std::vector<std::uint8_t> padded(6U * capacity, 0U);
    for (std::size_t row = 0; row < 6U; ++row)
      std::copy_n(mask.data() + row * 6U, 6U, padded.data() + row * capacity);
    assert(packFlashOrderedIds(mask, 2U, 3U, 6U, capacity) ==
           packFlashOrderedIds(padded, 2U, 3U, capacity, capacity));
  }
  assert((packFlashOrderedIds({1, 1, 1, 0, 0, 0}, 1U, 2U, 3U, 4U) ==
          std::vector<std::int32_t>{0, 1, 2, -1, -1, -1, -1, -1}));

  auto expectOrderedFailure = [&](const std::vector<std::uint8_t>& badMask,
                                  std::size_t badHeads,
                                  std::size_t badQueries,
                                  std::size_t badKeys,
                                  std::size_t badCapacity) {
    expectFailure([&] {
      (void)packFlashOrderedIds(badMask, badHeads, badQueries, badKeys,
                                badCapacity);
    });
  };
  expectOrderedFailure(mask, 2U, 3U, 6U, 2U);
  auto badValue = mask;
  badValue[0] = 2U;
  expectOrderedFailure(badValue, 2U, 3U, 6U, 6U);
  expectOrderedFailure(std::vector<std::uint8_t>(mask.size() - 1U),
                       2U, 3U, 6U, 6U);
  expectOrderedFailure(mask, 2U, 3U, 6U, 2551U);
  expectOrderedFailure(mask, 2U, 3U, 6U, 0U);
  expectOrderedFailure(mask, 0U, 3U, 6U, 6U);
  expectOrderedFailure(mask, 2U, 3U, 2551U, 6U);
}

void testDirectOrderedIdsParityAndFallback() {
  constexpr std::size_t heads = 12U, queries = 1020U, batch = 16U, cap = 2550U, spatial = 510U;
  std::vector<float> q(heads * queries * 128U);
  for (std::size_t i = 0U; i < q.size(); ++i)
    q[i] = static_cast<float>(static_cast<int>(i % 17U) - 8) / 16.0F;

  for (const std::size_t r : {std::size_t{3U}, std::size_t{11U}}) {
    for (const std::size_t groups : {std::size_t{2U}, std::size_t{3U}, std::size_t{4U}, std::size_t{5U}}) {
      if (r == 3U && groups > 3U) continue;
      const std::size_t keys = groups * spatial;
      std::vector<float> k(heads * keys * 128U);
      for (std::size_t i = 0U; i < k.size(); ++i)
        k[i] = static_cast<float>(static_cast<int>(i % 37U) - 18) / 8.0F;
      FlashMaskConfig cfg;
      cfg.temporalWindows = 2U;
      cfg.spatialRows = 17U;
      cfg.spatialCols = 30U;
      cfg.localRange = r;
      cfg.cacheTemporalGroups = r == 3U ? 1U : 3U;

      const auto plan = tryPrepareFlashDirectIds(q.data(), heads, queries, k.data(), heads, keys, cfg);
      assert(plan.has_value());
      const auto layout = otc::upscale::buildFlashMaskLayout(q.data(), heads, queries, k.data(), heads, keys, cfg);
      std::vector<std::uint8_t> selected(heads * batch * keys);
      std::vector<std::int32_t> actual(heads * batch * cap);
      for (std::size_t start = 0U; start < queries; start += batch) {
        const auto n = std::min(batch, queries - start);
        std::fill(selected.begin(), selected.end(), 0U);
        for (std::size_t h = 0U; h < heads; ++h) {
          for (std::size_t i = 0U; i < n; ++i)
            std::copy_n(layout.blockMask.data() + (h * queries + start + i) * keys, keys,
                        selected.data() + (h * batch + i) * keys);
          for (std::size_t i = n; i < batch; ++i)
            selected[(h * batch + i) * keys] = 1U;
        }
        const auto expected = packFlashOrderedIds(selected, heads, batch, keys, cap);
        fillFlashDirectOrderedIds(*plan, start, n, batch, cap, actual.data());
        assert(actual == expected);
      }
    }
  }

  // Fallback triggers & non-sparse / invalid parity.
  auto smallQ = pooled(2U, 8U, 0.25F);
  auto smallK = pooled(2U, 8U, -0.5F);
  auto cfg = baseConfig();
  cfg.localRange.reset();
  assert(!tryPrepareFlashDirectIds(smallQ.data(), 2U, 8U, smallK.data(), 2U, 8U, cfg).has_value());

  cfg.localRange = 1U;
  cfg.topk = 1U;
  assert(!tryPrepareFlashDirectIds(smallQ.data(), 2U, 8U, smallK.data(), 2U, 8U, cfg).has_value());

  cfg.topk = 16U;
  auto hugeQ = pooled(2U, 8U, 1.0e20F);
  auto hugeK = pooled(2U, 8U, -1.0e20F);
  assert(!tryPrepareFlashDirectIds(hugeQ.data(), 2U, 8U, hugeK.data(), 2U, 8U, cfg).has_value());

  // candidateCount == groupWidth must fall back (strictly < required).
  cfg.localRange = 10U;
  assert(!tryPrepareFlashDirectIds(smallQ.data(), 2U, 8U, smallK.data(), 2U, 8U, cfg).has_value());

  // Non-sparse with localRange still emits direct IDs matching buildFlashMaskLayout.
  cfg.isSparse = false;
  cfg.localRange = 1U;
  const auto densePlan = tryPrepareFlashDirectIds(smallQ.data(), 2U, 8U, smallK.data(), 2U, 8U, cfg);
  assert(densePlan.has_value());
  const auto denseLayout = otc::upscale::buildFlashMaskLayout(smallQ.data(), 2U, 8U, smallK.data(), 2U, 8U, cfg);
  std::vector<std::int32_t> denseActual(2U * 8U * 8U);
  fillFlashDirectOrderedIds(*densePlan, 0U, 8U, 8U, 8U, denseActual.data());
  assert(denseActual == packFlashOrderedIds(denseLayout.blockMask, 2U, 8U, 8U, 8U));

  // Invalid inputs throw just like buildFlashMaskLayout.
  cfg.isSparse = true;
  cfg.localRange = 0U;
  expectFailure([&] {
    (void)tryPrepareFlashDirectIds(smallQ.data(), 2U, 8U, smallK.data(), 2U, 8U, cfg);
  });
  smallQ[0] = std::numeric_limits<float>::quiet_NaN();
  cfg.localRange = 1U;
  expectFailure([&] {
    (void)tryPrepareFlashDirectIds(smallQ.data(), 2U, 8U, smallK.data(), 2U, 8U, cfg);
  });

  // Malformed direct-fill bounds fail before corrupting output.
  std::vector<std::int32_t> sentinel(denseActual.size(), 77);
  expectFailure([&] {
    fillFlashDirectOrderedIds(*densePlan, 0U, 8U, 8U, 1U, sentinel.data());
  });
  assert(std::all_of(sentinel.begin(), sentinel.end(), [](std::int32_t v) { return v == 77; }));
  expectFailure([&] {
    fillFlashDirectOrderedIds(*densePlan, 8U, 1U, 8U, 8U, sentinel.data());
  });
  expectFailure([&] {
    fillFlashDirectOrderedIds(*densePlan, 0U, 8U, 8U, 8U, nullptr);
  });
}

void testParallelHeadSplitParity() {
  constexpr std::size_t heads = 12U;
  for (const auto [rows, cols] : {std::pair<std::size_t, std::size_t>{9U, 15U},
                                    {9U, 20U}, {12U, 20U}, {12U, 27U}}) {
    const std::size_t spatial = rows * cols;
    const std::size_t queries = 2U * spatial;
    const std::size_t keys = 5U * spatial;
    std::vector<float> q(heads * queries * 128U);
    std::vector<float> k(heads * keys * 128U);
    for (std::size_t i = 0U; i < q.size(); ++i)
      q[i] = static_cast<float>(static_cast<int>((i * 17U) % 29U) - 14) / 16.0F;
    for (std::size_t i = 0U; i < k.size(); ++i)
      k[i] = static_cast<float>(static_cast<int>((i * 31U) % 37U) - 18) / 16.0F;
    FlashMaskConfig cfg;
    cfg.temporalWindows = 2U;
    cfg.spatialRows = rows;
    cfg.spatialCols = cols;
    cfg.localRange = 11U;
    cfg.cacheTemporalGroups = 3U;
    const auto parallel = otc::upscale::buildFlashMaskLayout(
        q.data(), heads, queries, k.data(), heads, keys, cfg);
    const auto serial = otc::upscale::buildFlashMaskLayoutSerial(
        q.data(), heads, queries, k.data(), heads, keys, cfg);
    assert(parallel.blockMask == serial.blockMask);
    assert(parallel.cacheIndices == serial.cacheIndices);
    assert(parallel.retainedKeyBlocks == serial.retainedKeyBlocks);
  }
}

void testWarmedPoolFpControlParity() {
#if defined(__x86_64__) || defined(_M_X64)
  struct FpGuard final {
    int oldRound = std::fegetround();
    unsigned int oldMxcsr = _mm_getcsr();
    ~FpGuard() noexcept {
      std::fesetround(oldRound);
      _mm_setcsr(oldMxcsr);
    }
  } guard;

  // B1 reproduction: warm the pool in nearest mode, then mutate ONLY SSE RC
  // on the caller (which glibc fegetround() does not observe).
  constexpr std::size_t heads = 12U, rows = 6U, cols = 6U, qBlocks = 72U, kBlocks = 72U;
  std::vector<float> q(heads * qBlocks * 128U, 0.0F);
  std::vector<float> k(heads * kBlocks * 128U, 0.0F);
  for (std::size_t h = 0U; h < heads; ++h) {
    for (std::size_t row = 0U; row < qBlocks; ++row) {
      float* qv = q.data() + (h * qBlocks + row) * 128U;
      qv[0] = 1.0F; qv[1] = 1.0F; qv[2] = 1.0F;
    }
    float* kv = k.data() + (h * kBlocks + 1U) * 128U;
    kv[0] = 134217728.0F; kv[1] = 1.0F; kv[2] = -134217728.0F;
  }
  FlashMaskConfig cfg;
  cfg.temporalWindows = 2U;
  cfg.spatialRows = rows;
  cfg.spatialCols = cols;
  cfg.localRange = 11U;
  // Warm pool threads in round-to-nearest.
  (void)otc::upscale::buildFlashMaskLayout(q.data(), heads, qBlocks, k.data(), heads, kBlocks, cfg);

  // Flip ONLY MXCSR RC to round upward.
  _MM_SET_ROUNDING_MODE(_MM_ROUND_UP);
  const auto serialUp = otc::upscale::buildFlashMaskLayoutSerial(q.data(), heads, qBlocks, k.data(), heads, kBlocks, cfg);
  const auto parallelUp = otc::upscale::buildFlashMaskLayout(q.data(), heads, qBlocks, k.data(), heads, kBlocks, cfg);
  assert(parallelUp.blockMask == serialUp.blockMask);
  assert(packFlashOrderedIds(parallelUp.blockMask, heads, qBlocks, kBlocks, kBlocks) ==
         packFlashOrderedIds(serialUp.blockMask, heads, qBlocks, kBlocks, kBlocks));
  for (std::size_t h = 0U; h < heads; ++h) {
    for (std::size_t row = 0U; row < qBlocks; ++row) {
      assert(parallelUp.blockMask[(h * qBlocks + row) * kBlocks + 1U] == 1U);
      assert(parallelUp.blockMask[(h * qBlocks + row) * kBlocks + 0U] == 0U);
    }
  }

  // Flip FTZ/DAZ on caller only -> must still match serial exactly.
  _mm_setcsr(guard.oldMxcsr | 0x8040U);
  const auto serialFtz = otc::upscale::buildFlashMaskLayoutSerial(q.data(), heads, qBlocks, k.data(), heads, kBlocks, cfg);
  const auto parallelFtz = otc::upscale::buildFlashMaskLayout(q.data(), heads, qBlocks, k.data(), heads, kBlocks, cfg);
  assert(parallelFtz.blockMask == serialFtz.blockMask);

  // Flip scalar rounding to downward on caller -> must still match serial.
  _mm_setcsr(guard.oldMxcsr);
  std::fesetround(FE_DOWNWARD);
  const auto serialDown = otc::upscale::buildFlashMaskLayoutSerial(q.data(), heads, qBlocks, k.data(), heads, kBlocks, cfg);
  const auto parallelDown = otc::upscale::buildFlashMaskLayout(q.data(), heads, qBlocks, k.data(), heads, kBlocks, cfg);
  assert(parallelDown.blockMask == serialDown.blockMask);
#endif
}

}  // namespace

int main() {
  testNonSparseCandidateAndRetention();
  testStrictTiesAndEmptyRepair();
  testShortcutWithExtremeFiniteValues();
  testRetentionAndHeadBroadcast();
  testInvalidInputs();
  testOrderedIds();
  testDirectOrderedIdsParityAndFallback();
  testParallelHeadSplitParity();
  testWarmedPoolFpControlParity();
  return 0;
}
