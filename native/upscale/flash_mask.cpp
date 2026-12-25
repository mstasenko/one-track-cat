#include "flash_mask.hpp"
#include "parallel_for.hpp"

#include <algorithm>
#include <cfenv>
#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#if defined(__x86_64__) || defined(_M_X64)
#include <immintrin.h>
#endif

namespace otc::upscale {
namespace {

constexpr std::size_t kHeadDim = 128U;
[[noreturn]] void fail(const std::string& message) {
  throw std::invalid_argument("Flash mask: " + message);
}

void require(bool condition, std::string_view message) {
  if (!condition) fail(std::string(message));
}

std::size_t checkedMultiply(std::size_t left,
                            std::size_t right,
                            const char* label) {
  require(left == 0U || right <= std::numeric_limits<std::size_t>::max() / left,
          std::string(label) + " size overflow");
  return left * right;
}

void requirePositive(std::size_t value, const std::string& label) {
  require(value != 0U, label + " must be positive");
}

std::size_t checkedTensorElements(std::size_t heads,
                                  std::size_t blocks,
                                  const char* label) {
  return checkedMultiply(checkedMultiply(heads, blocks, label), kHeadDim, label);
}

void validatePooled(const float* values,
                    std::size_t heads,
                    std::size_t blocks,
                    const char* label) {
  requirePositive(heads, std::string(label) + " heads");
  requirePositive(blocks, std::string(label) + " blocks");
  const auto elements = checkedTensorElements(heads, blocks, label);
  require(values != nullptr, std::string(label) + " pointer is null");
  for (std::size_t index = 0U; index < elements; ++index) {
    if (!std::isfinite(values[index]))
      fail(std::string(label) + " contains non-finite values");
  }
}

// Inclusive overflow-free interval matching the source's signed window math.
std::pair<std::size_t, std::size_t> windowBounds(std::size_t center,
                                                 std::size_t extent,
                                                 std::size_t localRange) {
  const std::size_t half = localRange / 2U;
  if (half > center) {
    const std::size_t delta = half - center;
    const std::size_t upper = localRange - 1U - delta;
    return {0U, std::min(upper, extent - 1U)};
  }
  const std::size_t start = center - half;
  const std::size_t width = localRange - 1U;
  const std::size_t available = (extent - 1U) - start;
  const std::size_t upper = width >= available ? extent - 1U : start + width;
  return {start, upper};
}

bool inWindow(std::size_t coordinate,
              std::size_t extent,
              std::size_t center,
              std::size_t localRange) {
  const auto [start, upper] = windowBounds(center, extent, localRange);
  return coordinate >= start && coordinate <= upper;
}

std::vector<std::uint8_t> candidateMask(std::size_t queryBlocks,
                                        std::size_t keyBlocks,
                                        std::size_t rows,
                                        std::size_t cols,
                                        const std::optional<std::size_t>& localRange) {
  const std::size_t spatialBlocks = checkedMultiply(rows, cols, "spatial grid");
  const std::size_t size = checkedMultiply(queryBlocks, keyBlocks, "candidate mask");
  std::vector<std::uint8_t> candidates(size, 0U);
  for (std::size_t query = 0U; query < queryBlocks; ++query) {
    const std::size_t querySpatial = query % spatialBlocks;
    const std::size_t queryRow = querySpatial / cols;
    const std::size_t queryCol = querySpatial % cols;
    for (std::size_t key = 0U; key < keyBlocks; ++key) {
      bool selected = true;
      if (localRange.has_value()) {
        const std::size_t keySpatial = key % spatialBlocks;
        selected = inWindow(keySpatial / cols, rows, queryRow, *localRange) &&
                   inWindow(keySpatial % cols, cols, queryCol, *localRange);
      }
      candidates[query * keyBlocks + key] = selected ? 1U : 0U;
    }
  }
  return candidates;
}

double scoreBound(const float* q,
                  std::size_t qElements,
                  const float* k,
                  std::size_t kElements) {
  float qMaximum = 0.0F;
  float kMaximum = 0.0F;
  for (std::size_t index = 0U; index < qElements; ++index)
    qMaximum = std::max(qMaximum, std::fabs(q[index]));
  for (std::size_t index = 0U; index < kElements; ++index)
    kMaximum = std::max(kMaximum, std::fabs(k[index]));
  return static_cast<double>(qMaximum) * static_cast<double>(kMaximum) *
         static_cast<double>(kHeadDim);
}

bool shortcutSafe(const std::vector<std::uint8_t>& candidates,
                  std::size_t queryBlocks,
                  std::size_t keyBlocks,
                  std::size_t groupedTemporal,
                  std::size_t topk,
                  double bound) {
  require(groupedTemporal != 0U, "temporal group count must be positive");
  require(queryBlocks % groupedTemporal == 0U,
          "query blocks do not divide temporal groups");
  const std::size_t groupRows = queryBlocks / groupedTemporal;
  const std::size_t groupWidth = checkedMultiply(groupRows, keyBlocks, "group");
  const std::size_t count = std::min(groupWidth - 1U, topk);
  if (!(std::isfinite(bound) &&
        bound <= static_cast<double>(std::numeric_limits<float>::max()) / 4.0))
    return false;
  for (std::size_t group = 0U; group < groupedTemporal; ++group) {
    std::size_t candidateCount = 0U;
    const std::size_t firstRow = group * groupRows;
    for (std::size_t row = 0U; row < groupRows; ++row) {
      for (std::size_t key = 0U; key < keyBlocks; ++key)
        candidateCount += candidates[(firstRow + row) * keyBlocks + key] != 0U;
    }
    if (!(candidateCount < groupWidth && count >= candidateCount)) return false;
  }
  return true;
}

std::size_t resolvedTopk(const FlashMaskConfig& config,
                         std::size_t spatialBlocks) {
  if (config.topk.has_value()) return *config.topk;
  require(std::isfinite(config.topkRatio) && config.topkRatio >= 0.0,
          "topk ratio must be finite and nonnegative");
  const double spatial = static_cast<double>(spatialBlocks);
  const double raw = spatial * spatial * config.topkRatio;
  require(std::isfinite(raw), "derived topk is not finite");
  const double maximum = static_cast<double>(std::numeric_limits<std::size_t>::max());
  require(raw < maximum, "derived topk exceeds size capacity");
  const auto base = static_cast<std::size_t>(raw);
  return base == 0U ? 0U : base - 1U;
}

float dotProduct(const float* left, const float* right) {
  float accumulator = 0.0F;
  for (std::size_t channel = 0U; channel < kHeadDim; ++channel) {
    const float product = left[channel] * right[channel];
    accumulator = static_cast<float>(accumulator + product);
  }
  return accumulator;
}

void fillEmptyRows(std::vector<std::uint8_t>& mask,
                   std::size_t heads,
                   std::size_t queryBlocks,
                   std::size_t keyBlocks,
                   const std::vector<std::uint8_t>& candidates) {
  for (std::size_t head = 0U; head < heads; ++head) {
    for (std::size_t query = 0U; query < queryBlocks; ++query) {
      const std::size_t row = query * keyBlocks;
      std::size_t first = keyBlocks;
      bool any = false;
      for (std::size_t key = 0U; key < keyBlocks; ++key) {
        if (mask[(head * queryBlocks + query) * keyBlocks + key] != 0U) {
          any = true;
          break;
        }
        if (first == keyBlocks && candidates[row + key] != 0U) first = key;
      }
      if (!any) {
        require(first != keyBlocks, "candidate row is empty");
        mask[(head * queryBlocks + query) * keyBlocks + first] = 1U;
      }
    }
  }
}

void sparseWeights(std::vector<float>& weights,
                   const float* q,
                   const float* k,
                   std::size_t heads,
                   std::size_t queryBlocks,
                   std::size_t keyBlocks,
                   const std::vector<std::uint8_t>& candidates) {
  const float scale = static_cast<float>(std::sqrt(128.0));
  for (std::size_t head = 0U; head < heads; ++head) {
    const float* qHead = q + head * queryBlocks * kHeadDim;
    const float* kHead = k + head * keyBlocks * kHeadDim;
    for (std::size_t query = 0U; query < queryBlocks; ++query) {
      const std::size_t weightRow = (head * queryBlocks + query) * keyBlocks;
      float maximum = -std::numeric_limits<float>::infinity();
      for (std::size_t key = 0U; key < keyBlocks; ++key) {
        if (candidates[query * keyBlocks + key] == 0U) {
          weights[weightRow + key] = 0.0F;
          continue;
        }
        const float score = dotProduct(qHead + query * kHeadDim,
                                       kHead + key * kHeadDim) /
                            scale;
        require(std::isfinite(score), "FP32 score overflow");
        weights[weightRow + key] = score;
        maximum = std::max(maximum, score);
      }
      require(std::isfinite(maximum), "candidate row has no finite score");
      float sum = 0.0F;
      for (std::size_t key = 0U; key < keyBlocks; ++key) {
        if (candidates[query * keyBlocks + key] == 0U) continue;
        const float shifted = weights[weightRow + key] - maximum;
        const float value = static_cast<float>(std::exp(shifted));
        sum = static_cast<float>(sum + value);
      }
      require(std::isfinite(sum) && sum > 0.0F, "softmax normalization failed");
      const float logSum = maximum + static_cast<float>(std::log(sum));
      require(std::isfinite(logSum), "softmax log-sum-exp is non-finite");
      for (std::size_t key = 0U; key < keyBlocks; ++key) {
        if (candidates[query * keyBlocks + key] == 0U) continue;
        weights[weightRow + key] = static_cast<float>(
            std::exp(weights[weightRow + key] - logSum));
      }
    }
  }
}

void strictGroupedTopk(std::vector<std::uint8_t>& mask,
                       const std::vector<float>& weights,
                       const std::vector<std::uint8_t>& candidates,
                       std::size_t heads,
                       std::size_t queryBlocks,
                       std::size_t keyBlocks,
                       std::size_t groupedTemporal,
                       std::size_t topk) {
  const std::size_t groupRows = queryBlocks / groupedTemporal;
  const std::size_t groupWidth = checkedMultiply(groupRows, keyBlocks, "group");
  const std::size_t count = std::min(groupWidth - 1U, topk);
  const std::size_t kth = groupWidth - count - 1U;
  std::vector<float> grouped(groupWidth);
  for (std::size_t head = 0U; head < heads; ++head) {
    for (std::size_t group = 0U; group < groupedTemporal; ++group) {
      const std::size_t firstRow = group * groupRows;
      std::size_t position = 0U;
      for (std::size_t row = 0U; row < groupRows; ++row) {
        for (std::size_t key = 0U; key < keyBlocks; ++key, ++position) {
          const std::size_t source =
              (head * queryBlocks + firstRow + row) * keyBlocks + key;
          grouped[position] = candidates[(firstRow + row) * keyBlocks + key] != 0U
                                   ? weights[source]
                                   : -std::numeric_limits<float>::infinity();
        }
      }
      std::nth_element(grouped.begin(), grouped.begin() + kth, grouped.end());
      const float threshold = grouped[kth];
      position = 0U;
      for (std::size_t row = 0U; row < groupRows; ++row) {
        for (std::size_t key = 0U; key < keyBlocks; ++key, ++position) {
          const std::size_t source =
              (head * queryBlocks + firstRow + row) * keyBlocks + key;
          mask[source] = candidates[(firstRow + row) * keyBlocks + key] != 0U &&
                                 weights[source] > threshold
                             ? 1U
                             : 0U;
        }
      }
    }
  }
}

struct ValidatedMaskInputs final {
  std::size_t spatialBlocks = 0U;
  std::size_t groups = 0U;
  std::size_t topk = 0U;
  std::size_t groupedTemporal = 0U;
  std::size_t groupRows = 0U;
  std::size_t groupWidth = 0U;
  std::size_t qElements = 0U;
  std::size_t kElements = 0U;
};

ValidatedMaskInputs validateMaskInputs(const float* q,
                                       std::size_t qHeads,
                                       std::size_t qBlocks,
                                       const float* k,
                                       std::size_t kHeads,
                                       std::size_t kBlocks,
                                       const FlashMaskConfig& config) {
  require(qHeads == kHeads, "Q/K head counts differ");
  require(kBlocks <= static_cast<std::size_t>(std::numeric_limits<std::int32_t>::max()),
          "key block count exceeds int32 index capacity");
  validatePooled(q, qHeads, qBlocks, "Q pooled input");
  validatePooled(k, kHeads, kBlocks, "K pooled input");
  requirePositive(config.spatialRows, "spatial rows");
  requirePositive(config.spatialCols, "spatial columns");
  requirePositive(config.temporalWindows, "temporal windows");
  requirePositive(config.temporalBlockSize, "temporal block size");
  require(config.temporalWindows % config.temporalBlockSize == 0U,
          "temporal block size must divide temporal windows");
  const std::size_t spatialBlocks =
      checkedMultiply(config.spatialRows, config.spatialCols, "spatial grid");
  require(qBlocks % config.temporalWindows == 0U &&
              qBlocks / config.temporalWindows == spatialBlocks,
          "query layout does not match temporal windows and spatial grid");
  require(kBlocks % spatialBlocks == 0U,
          "key cache must contain complete spatial grids");
  if (config.localRange.has_value())
    require(*config.localRange != 0U, "local range must be positive");
  const std::size_t topk = resolvedTopk(config, spatialBlocks);
  const std::size_t groupedTemporal =
      config.temporalWindows / config.temporalBlockSize;
  const std::size_t groupRows = qBlocks / groupedTemporal;
  const std::size_t groupWidth = checkedMultiply(groupRows, kBlocks, "group");
  require(groupWidth > 0U, "group width must be positive");
  return {spatialBlocks, kBlocks / spatialBlocks, topk, groupedTemporal, groupRows,
          groupWidth, checkedTensorElements(qHeads, qBlocks, "Q pooled input"),
          checkedTensorElements(kHeads, kBlocks, "K pooled input")};
}

// Capture all FP controls that can affect dot/exp/top-k rounding or denormals.
// Returns nullopt on architectures where we cannot prove full worker parity.
// On x86-64, fegetround() only inspects x87 RC on glibc, so we also inspect
// MXCSR bits RC (13-14), FTZ (15), and DAZ (6) while ignoring sticky flags.
struct FpControlState final {
  int scalarRound = 0;
  unsigned int mxcsr = 0U;
  bool operator==(const FpControlState& other) const noexcept {
    return scalarRound == other.scalarRound && mxcsr == other.mxcsr;
  }
  bool operator!=(const FpControlState& other) const noexcept {
    return !(*this == other);
  }
};

std::optional<FpControlState> fpControlState() noexcept {
#if defined(__x86_64__) || defined(_M_X64)
  constexpr unsigned int kMxcsrControlMask = 0xe040U;
  return FpControlState{std::fegetround(), _mm_getcsr() & kMxcsrControlMask};
#else
  return std::nullopt;
#endif
}

void computeSparseHead(std::size_t head,
                       const float* q,
                       const float* k,
                       std::size_t qBlocks,
                       std::size_t kBlocks,
                       std::size_t headStride,
                       const std::vector<std::uint8_t>& candidates,
                       std::size_t groupedTemporal,
                       std::size_t topk,
                       std::vector<std::uint8_t>& blockMask) {
  std::vector<float> headWeights(headStride, 0.0F);
  std::vector<std::uint8_t> headMask(headStride, 0U);
  sparseWeights(headWeights, q + head * qBlocks * kHeadDim,
                k + head * kBlocks * kHeadDim, 1U, qBlocks, kBlocks, candidates);
  strictGroupedTopk(headMask, headWeights, candidates, 1U, qBlocks, kBlocks,
                    groupedTemporal, topk);
  std::copy(headMask.begin(), headMask.end(), blockMask.begin() + head * headStride);
}

}  // namespace

FlashMaskLayout buildFlashMaskLayoutImpl(const float* q,
                                          std::size_t qHeads,
                                          std::size_t qBlocks,
                                          const float* k,
                                          std::size_t kHeads,
                                          std::size_t kBlocks,
                                          const FlashMaskConfig& config,
                                          bool allowParallel) {
  const auto info = validateMaskInputs(q, qHeads, qBlocks, k, kHeads, kBlocks, config);
  const std::size_t spatialBlocks = info.spatialBlocks;
  const std::size_t topk = info.topk;
  const std::size_t groupedTemporal = info.groupedTemporal;

  const auto candidates = candidateMask(
      qBlocks, kBlocks, config.spatialRows, config.spatialCols,
      config.localRange);
  const std::size_t maskSize = checkedMultiply(
      checkedMultiply(qHeads, qBlocks, "mask"), kBlocks, "mask");
  FlashMaskLayout result;
  result.heads = qHeads;
  result.queryBlocks = qBlocks;
  result.keyBlocks = kBlocks;
  result.blockMask.assign(maskSize, 0U);

  if (!config.isSparse) {
    for (std::size_t head = 0U; head < qHeads; ++head)
      std::copy(candidates.begin(), candidates.end(),
                result.blockMask.begin() + head * qBlocks * kBlocks);
  } else {
    const double bound = scoreBound(q, info.qElements, k, info.kElements);
    const bool shortcut = shortcutSafe(
        candidates, qBlocks, kBlocks, groupedTemporal, topk, bound);
    if (shortcut) {
      for (std::size_t head = 0U; head < qHeads; ++head)
        std::copy(candidates.begin(), candidates.end(),
                  result.blockMask.begin() + head * qBlocks * kBlocks);
    } else {
      require(std::isfinite(bound) &&
                  bound <= static_cast<double>(std::numeric_limits<float>::max()) / 2.0,
              "finite pooled Q/K values exceed the safe FP32 score bound");
      const std::size_t headStride = checkedMultiply(qBlocks, kBlocks, "head mask");
      const auto callerFp = allowParallel && qHeads > 1U && headStride >= 4096U
                                ? fpControlState()
                                : std::nullopt;
      if (callerFp.has_value()) {
        std::vector<std::uint8_t> fallback(qHeads, 0U);
        sharedCpuPool().parallelFor(qHeads, [&](std::size_t head) {
          if (fpControlState() != callerFp) {
            fallback[head] = 1U;
            return;
          }
          computeSparseHead(head, q, k, qBlocks, kBlocks, headStride,
                            candidates, groupedTemporal, topk, result.blockMask);
        });
        for (std::size_t head = 0U; head < qHeads; ++head) {
          if (!fallback[head]) continue;
          computeSparseHead(head, q, k, qBlocks, kBlocks, headStride,
                            candidates, groupedTemporal, topk, result.blockMask);
        }
      } else {
        const std::size_t weightSize = checkedMultiply(qHeads, headStride, "weights");
        std::vector<float> weights(weightSize, 0.0F);
        sparseWeights(weights, q, k, qHeads, qBlocks, kBlocks, candidates);
        strictGroupedTopk(result.blockMask, weights, candidates, qHeads, qBlocks,
                          kBlocks, groupedTemporal, topk);
      }
    }
  }
  fillEmptyRows(result.blockMask, qHeads, qBlocks, kBlocks, candidates);

  std::size_t keep = spatialBlocks;
  if (config.cacheTemporalGroups != 0U) {
    if (config.cacheTemporalGroups > info.groups)
      keep = kBlocks;
    else
      keep = config.cacheTemporalGroups * spatialBlocks;
  }
  keep = std::min(keep, kBlocks);
  result.retainedKeyBlocks = keep;
  const std::size_t indexSize = checkedMultiply(qHeads, keep, "cache indices");
  result.cacheIndices.resize(indexSize);
  for (std::size_t head = 0U; head < qHeads; ++head) {
    for (std::size_t offset = 0U; offset < keep; ++offset) {
      const std::size_t index = kBlocks - keep + offset;
      require(index <= static_cast<std::size_t>(std::numeric_limits<std::int32_t>::max()),
              "cache index exceeds int32 capacity");
      result.cacheIndices[head * keep + offset] = static_cast<std::int32_t>(index);
    }
  }
  return result;
}

FlashMaskLayout buildFlashMaskLayout(const float* q,
                                     std::size_t qHeads,
                                     std::size_t qBlocks,
                                     const float* k,
                                     std::size_t kHeads,
                                     std::size_t kBlocks,
                                     const FlashMaskConfig& config) {
  return buildFlashMaskLayoutImpl(q, qHeads, qBlocks, k, kHeads, kBlocks, config, true);
}

FlashMaskLayout buildFlashMaskLayoutSerial(const float* q,
                                           std::size_t qHeads,
                                           std::size_t qBlocks,
                                           const float* k,
                                           std::size_t kHeads,
                                           std::size_t kBlocks,
                                           const FlashMaskConfig& config) {
  return buildFlashMaskLayoutImpl(q, qHeads, qBlocks, k, kHeads, kBlocks, config, false);
}

std::optional<FlashDirectMask> tryPrepareFlashDirectIds(
    const float* q,
    std::size_t qHeads,
    std::size_t qBlocks,
    const float* k,
    std::size_t kHeads,
    std::size_t kBlocks,
    const FlashMaskConfig& config) {
  const auto info = validateMaskInputs(q, qHeads, qBlocks, k, kHeads, kBlocks, config);
  if (!config.localRange.has_value() || kBlocks > 2550U || info.groups == 0U)
    return std::nullopt;
  const std::size_t localRange = *config.localRange;
  std::size_t rowSum = 0U;
  std::size_t maxRowSpan = 0U;
  for (std::size_t row = 0U; row < config.spatialRows; ++row) {
    const auto [lo, hi] = windowBounds(row, config.spatialRows, localRange);
    const std::size_t span = hi - lo + 1U;
    rowSum += span;
    maxRowSpan = std::max(maxRowSpan, span);
  }
  std::size_t colSum = 0U;
  std::size_t maxColSpan = 0U;
  for (std::size_t col = 0U; col < config.spatialCols; ++col) {
    const auto [lo, hi] = windowBounds(col, config.spatialCols, localRange);
    const std::size_t span = hi - lo + 1U;
    colSum += span;
    maxColSpan = std::max(maxColSpan, span);
  }
  // Exact group candidate count matches shortcutSafe without building the dense mask.
  const std::size_t spatialPairs = checkedMultiply(rowSum, colSum, "direct candidates");
  const std::size_t groupCandidates = checkedMultiply(
      checkedMultiply(spatialPairs, info.groups, "direct candidates"),
      config.temporalBlockSize, "direct candidates");
  const std::size_t perQueryMax = checkedMultiply(
      checkedMultiply(maxRowSpan, maxColSpan, "direct row"), info.groups, "direct row");
  if (config.isSparse) {
    const double bound = scoreBound(q, info.qElements, k, info.kElements);
    const std::size_t count = std::min(info.groupWidth - 1U, info.topk);
    if (!(std::isfinite(bound) &&
          bound <= static_cast<double>(std::numeric_limits<float>::max()) / 4.0 &&
          groupCandidates < info.groupWidth && count >= groupCandidates))
      return std::nullopt;
  }
  return FlashDirectMask{qHeads, qBlocks, kBlocks, config.spatialRows,
                         config.spatialCols, info.groups, localRange, perQueryMax};
}

void fillFlashDirectOrderedIds(const FlashDirectMask& plan,
                               std::size_t queryStart,
                               std::size_t queryCount,
                               std::size_t queryBatch,
                               std::size_t capacity,
                               std::int32_t* out) {
  requirePositive(plan.heads, "direct-ID heads");
  requirePositive(plan.queryBlocks, "direct-ID query blocks");
  requirePositive(plan.keyBlocks, "direct-ID key blocks");
  requirePositive(plan.spatialRows, "direct-ID spatial rows");
  requirePositive(plan.spatialCols, "direct-ID spatial cols");
  requirePositive(plan.groups, "direct-ID groups");
  requirePositive(plan.localRange, "direct-ID local range");
  requirePositive(queryBatch, "direct-ID batch");
  requirePositive(capacity, "direct-ID capacity");
  require(plan.keyBlocks <= 2550U, "direct-ID key blocks exceed split-key limit");
  require(capacity <= 2550U, "direct-ID capacity exceeds split-key limit");
  const std::size_t spatialBlocks =
      checkedMultiply(plan.spatialRows, plan.spatialCols, "direct-ID spatial grid");
  require(checkedMultiply(spatialBlocks, plan.groups, "direct-ID key blocks") == plan.keyBlocks,
          "direct-ID key count mismatch");
  require(plan.perQueryMax <= capacity, "direct-ID row exceeds capacity");
  require(queryStart < plan.queryBlocks && queryCount <= plan.queryBlocks - queryStart &&
              queryCount <= queryBatch, "direct-ID query slice is out of range");
  require(out != nullptr, "direct-ID output pointer is null");
  const std::size_t headStride = checkedMultiply(queryBatch, capacity, "direct-ID head stride");
  (void)checkedMultiply(plan.heads, headStride, "direct-ID output");

  std::fill_n(out, headStride, std::int32_t{-1});
  for (std::size_t i = 0U; i < queryBatch; ++i) {
    auto* dst = out + i * capacity;
    if (i >= queryCount) {
      dst[0] = 0;
      continue;
    }
    const std::size_t s = (queryStart + i) % spatialBlocks;
    const auto [yLo, yHi] = windowBounds(s / plan.spatialCols, plan.spatialRows, plan.localRange);
    const auto [xLo, xHi] = windowBounds(s % plan.spatialCols, plan.spatialCols, plan.localRange);
    std::size_t written = 0U;
    for (std::size_t g = 0U; g < plan.groups; ++g) {
      const std::size_t gBase = g * spatialBlocks;
      for (std::size_t a = yLo; a <= yHi; ++a) {
        const std::size_t rowBase = gBase + a * plan.spatialCols;
        for (std::size_t b = xLo; b <= xHi; ++b) {
          require(written < capacity, "direct-ID row exceeds capacity");
          dst[written++] = static_cast<std::int32_t>(rowBase + b);
        }
      }
    }
  }
  for (std::size_t h = 1U; h < plan.heads; ++h)
    std::copy_n(out, headStride, out + h * headStride);
}

std::vector<std::int32_t> packFlashOrderedIds(
    const std::vector<std::uint8_t>& blockMask,
    std::size_t heads,
    std::size_t queryBlocks,
    std::size_t keyBlocks,
    std::size_t capacity) {
  requirePositive(heads, "ordered-ID heads");
  requirePositive(queryBlocks, "ordered-ID query blocks");
  requirePositive(keyBlocks, "ordered-ID key blocks");
  requirePositive(capacity, "ordered-ID capacity");
  require(keyBlocks <= 2550U, "ordered-ID key blocks exceed split-key limit");
  require(capacity <= 2550U, "ordered-ID capacity exceeds split-key limit");

  const auto rowCount = checkedMultiply(heads, queryBlocks, "ordered-ID rows");
  const auto expectedMask = checkedMultiply(rowCount, keyBlocks, "ordered-ID mask");
  require(blockMask.size() == expectedMask, "ordered-ID mask size changed");
  const auto outputSize = checkedMultiply(rowCount, capacity, "ordered-ID output");
  std::vector<std::int32_t> packed(outputSize, -1);

  for (std::size_t row = 0U; row < rowCount; ++row) {
    std::size_t selected = 0U;
    for (std::size_t key = 0U; key < keyBlocks; ++key) {
      const auto value = blockMask[row * keyBlocks + key];
      require(value <= 1U, "ordered-ID mask must contain only 0/1 values");
      if (value == 0U) continue;
      require(selected < capacity, "ordered-ID row exceeds capacity");
      packed[row * capacity + selected] = static_cast<std::int32_t>(key);
      ++selected;
    }
  }
  return packed;
}

}  // namespace otc::upscale
