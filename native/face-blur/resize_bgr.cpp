#include "resize_bgr.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <limits>
#include <stdexcept>
#include <utility>

#if (defined(__x86_64__) || defined(_M_X64)) && (defined(__GNUC__) || defined(__clang__))
#include <immintrin.h>
#define OTC_FACE_X86_AVX2_DISPATCH 1
#endif

namespace otc::face {

namespace {

int nearest(int coordinate, int limit) { return std::clamp(coordinate, 0, limit - 1); }

#ifdef OTC_FACE_X86_AVX2_DISPATCH
__attribute__((target("avx2")))
void fillHorizontalRowAvx2(const std::uint8_t* rowBase,
                           const std::array<int, faceModelSize>& leftOffset,
                           const std::array<int, faceModelSize>& leftShift,
                           const std::array<int, faceModelSize>& rightOffset,
                           const std::array<int, faceModelSize>& rightShift,
                           const std::array<float, faceModelSize>& fx,
                           float* row) {
  const __m256i mask = _mm256_set1_epi32(0xff);
  const __m256 ones = _mm256_set1_ps(1.0F);
  float* bDest = row;
  float* gDest = row + static_cast<std::size_t>(faceModelSize);
  float* rDest = row + 2U * static_cast<std::size_t>(faceModelSize);
  for (int x = 0; x < faceModelSize; x += 8) {
    const auto idx = static_cast<std::size_t>(x);
    const __m256i loff = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(leftOffset.data() + idx));
    const __m256i lsh = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(leftShift.data() + idx));
    const __m256i roff = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(rightOffset.data() + idx));
    const __m256i rsh = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(rightShift.data() + idx));
    // For the last pixel (width >= 2), offset is backed up by 1 byte and shifted
    // right 8 bits so the 4-byte gather stays strictly inside the source row.
    const __m256i lp = _mm256_srlv_epi32(_mm256_i32gather_epi32(reinterpret_cast<const int*>(rowBase), loff, 1), lsh);
    const __m256i rp = _mm256_srlv_epi32(_mm256_i32gather_epi32(reinterpret_cast<const int*>(rowBase), roff, 1), rsh);
    const __m256 fxv = _mm256_loadu_ps(fx.data() + idx);
    const __m256 inv = _mm256_sub_ps(ones, fxv);

    const __m256 lr = _mm256_cvtepi32_ps(_mm256_and_si256(lp, mask));
    const __m256 rr = _mm256_cvtepi32_ps(_mm256_and_si256(rp, mask));
    const __m256 lg = _mm256_cvtepi32_ps(_mm256_and_si256(_mm256_srli_epi32(lp, 8), mask));
    const __m256 rg = _mm256_cvtepi32_ps(_mm256_and_si256(_mm256_srli_epi32(rp, 8), mask));
    const __m256 lb = _mm256_cvtepi32_ps(_mm256_and_si256(_mm256_srli_epi32(lp, 16), mask));
    const __m256 rb = _mm256_cvtepi32_ps(_mm256_and_si256(_mm256_srli_epi32(rp, 16), mask));

    // Separate mul+add (no FMA) preserves bit-identical float32 scalar rounding.
    _mm256_storeu_ps(rDest + idx, _mm256_add_ps(_mm256_mul_ps(lr, inv), _mm256_mul_ps(rr, fxv)));
    _mm256_storeu_ps(gDest + idx, _mm256_add_ps(_mm256_mul_ps(lg, inv), _mm256_mul_ps(rg, fxv)));
    _mm256_storeu_ps(bDest + idx, _mm256_add_ps(_mm256_mul_ps(lb, inv), _mm256_mul_ps(rb, fxv)));
  }
}

__attribute__((target("avx2")))
void blendVerticalRowAvx2(const float* topChannel,
                          const float* bottomChannel,
                          float fy,
                          float* destination) {
  const __m256 fyv = _mm256_set1_ps(fy);
  const __m256 inv = _mm256_sub_ps(_mm256_set1_ps(1.0F), fyv);
  for (int x = 0; x < faceModelSize; x += 8) {
    const __m256 t = _mm256_loadu_ps(topChannel + x);
    const __m256 b = _mm256_loadu_ps(bottomChannel + x);
    _mm256_storeu_ps(destination + x, _mm256_add_ps(_mm256_mul_ps(t, inv), _mm256_mul_ps(b, fyv)));
  }
}

bool avx2Supported() noexcept {
  static const bool supported = __builtin_cpu_supports("avx2");
  return supported;
}
#endif

}  // namespace

// Cache two horizontally interpolated rows, then blend each contiguous output row vertically.
void resizeBgrRegion(const std::vector<std::uint8_t>& rgb,
                     int frameWidth,
                     int frameHeight,
                     int regionX,
                     int regionY,
                     int regionWidth,
                     int regionHeight,
                     float* destination) {
  if (frameWidth <= 0 || frameHeight <= 0 || regionX < 0 || regionY < 0 ||
      regionWidth <= 0 || regionHeight <= 0 ||
      regionWidth > frameWidth || regionHeight > frameHeight ||
      regionX > frameWidth - regionWidth || regionY > frameHeight - regionHeight ||
      rgb.size() != static_cast<std::size_t>(frameWidth) * static_cast<std::size_t>(frameHeight) * 3U) {
    throw std::runtime_error("invalid resize region");
  }

  std::array<int, faceModelSize> x0;
  std::array<int, faceModelSize> x1;
  std::array<float, faceModelSize> fx;
#ifdef OTC_FACE_X86_AVX2_DISPATCH
  const bool useAvx2 = regionWidth >= 2 && avx2Supported() &&
                       static_cast<std::size_t>(regionWidth) * 3U <=
                           static_cast<std::size_t>(std::numeric_limits<int>::max());
  std::array<int, faceModelSize> leftOffset;
  std::array<int, faceModelSize> leftShift;
  std::array<int, faceModelSize> rightOffset;
  std::array<int, faceModelSize> rightShift;
#endif
  for (int x = 0; x < faceModelSize; ++x) {
    const float sourceX = (static_cast<float>(x) + 0.5F) * static_cast<float>(regionWidth) /
                              static_cast<float>(faceModelSize) - 0.5F;
    const auto idx = static_cast<std::size_t>(x);
    const int a = nearest(static_cast<int>(std::floor(sourceX)), regionWidth);
    const int b = nearest(a + 1, regionWidth);
    x0[idx] = a;
    x1[idx] = b;
    fx[idx] = std::clamp(sourceX - std::floor(sourceX), 0.0F, 1.0F);
#ifdef OTC_FACE_X86_AVX2_DISPATCH
    if (useAvx2) {
      const bool aLast = a == regionWidth - 1;
      const bool bLast = b == regionWidth - 1;
      leftOffset[idx] = a * 3 - (aLast ? 1 : 0);
      leftShift[idx] = aLast ? 8 : 0;
      rightOffset[idx] = b * 3 - (bLast ? 1 : 0);
      rightShift[idx] = bLast ? 8 : 0;
    }
#endif
  }

  constexpr std::size_t rowElements = 3U * static_cast<std::size_t>(faceModelSize);
  std::array<float, rowElements> rowStorageA;
  std::array<float, rowElements> rowStorageB;
  float* topRow = rowStorageA.data();
  float* bottomRow = rowStorageB.data();
  int topSource = -1;
  int bottomSource = -1;
  const std::size_t stride = static_cast<std::size_t>(frameWidth) * 3U;
  const std::uint8_t* regionBase = rgb.data() +
      (static_cast<std::size_t>(regionY) * static_cast<std::size_t>(frameWidth) +
       static_cast<std::size_t>(regionX)) * 3U;

  const auto fillHorizontalRow = [&](int sourceRow, float* row) {
    const std::uint8_t* rowPtr = regionBase + static_cast<std::size_t>(sourceRow) * stride;
#ifdef OTC_FACE_X86_AVX2_DISPATCH
    if (useAvx2) {
      fillHorizontalRowAvx2(rowPtr, leftOffset, leftShift, rightOffset, rightShift, fx, row);
      return;
    }
#endif
    for (int channel = 0; channel < 3; ++channel) {
      const int bgrChannel = 2 - channel;
      float* channelDestination = row + static_cast<std::size_t>(bgrChannel) * faceModelSize;
      for (int x = 0; x < faceModelSize; ++x) {
        const std::size_t xIndex = static_cast<std::size_t>(x);
        const std::size_t left = static_cast<std::size_t>(x0[xIndex]) * 3U;
        const std::size_t right = static_cast<std::size_t>(x1[xIndex]) * 3U;
        channelDestination[x] = static_cast<float>(rowPtr[left + static_cast<std::size_t>(channel)]) * (1.0F - fx[xIndex]) +
                                static_cast<float>(rowPtr[right + static_cast<std::size_t>(channel)]) * fx[xIndex];
      }
    }
  };

  for (int y = 0; y < faceModelSize; ++y) {
    const float sourceY = (static_cast<float>(y) + 0.5F) * static_cast<float>(regionHeight) /
                              static_cast<float>(faceModelSize) - 0.5F;
    const int y0 = nearest(static_cast<int>(std::floor(sourceY)), regionHeight);
    const int y1 = nearest(y0 + 1, regionHeight);
    const float fy = std::clamp(sourceY - std::floor(sourceY), 0.0F, 1.0F);

    if (topSource != y0) {
      if (bottomSource == y0) {
        std::swap(topRow, bottomRow);
        std::swap(topSource, bottomSource);
      } else {
        fillHorizontalRow(y0, topRow);
        topSource = y0;
      }
    }
    const float* sourceTop = topRow;
    const float* sourceBottom = sourceTop;
    if (y1 != y0) {
      if (bottomSource != y1) {
        fillHorizontalRow(y1, bottomRow);
        bottomSource = y1;
      }
      sourceBottom = bottomRow;
    }

    for (int channel = 0; channel < 3; ++channel) {
      const int bgrChannel = 2 - channel;
      // OMZ's model.yml passes --mean_values to Model Optimizer.  The converted IR
      // therefore owns the subtraction; this helper supplies only resized BGR pixels.
      const float* const topChannel = sourceTop +
          static_cast<std::size_t>(bgrChannel) * faceModelSize;
      const float* const bottomChannel = sourceBottom +
          static_cast<std::size_t>(bgrChannel) * faceModelSize;
      float* const channelDestination = destination +
          static_cast<std::size_t>(bgrChannel) * faceModelSize * faceModelSize +
          static_cast<std::size_t>(y) * faceModelSize;
#ifdef OTC_FACE_X86_AVX2_DISPATCH
      if (useAvx2) {
        blendVerticalRowAvx2(topChannel, bottomChannel, fy, channelDestination);
        continue;
      }
#endif
      for (int x = 0; x < faceModelSize; ++x) {
        channelDestination[x] = topChannel[x] * (1.0F - fy) + bottomChannel[x] * fy;
      }
    }
  }
}

void resizeBgr(const std::vector<std::uint8_t>& rgb,
               int width,
               int height,
               float* destination) {
  resizeBgrRegion(rgb, width, height, 0, 0, width, height, destination);
}

bool regionBytesEqual(const std::vector<std::uint8_t>& previous,
                      const std::vector<std::uint8_t>& current,
                      int frameWidth,
                      int frameHeight,
                      int regionX,
                      int regionY,
                      int regionWidth,
                      int regionHeight) {
  if (frameWidth <= 0 || frameHeight <= 0 || regionX < 0 || regionY < 0 ||
      regionWidth <= 0 || regionHeight <= 0 ||
      regionWidth > frameWidth || regionHeight > frameHeight ||
      regionX > frameWidth - regionWidth || regionY > frameHeight - regionHeight) {
    return false;
  }
  const std::size_t expected = static_cast<std::size_t>(frameWidth) *
                               static_cast<std::size_t>(frameHeight) * 3U;
  if (previous.size() != expected || current.size() != expected) return false;
  const std::size_t stride = static_cast<std::size_t>(frameWidth) * 3U;
  const std::size_t rowBytes = static_cast<std::size_t>(regionWidth) * 3U;
  const std::size_t offset = (static_cast<std::size_t>(regionY) * static_cast<std::size_t>(frameWidth) +
                              static_cast<std::size_t>(regionX)) * 3U;
  for (int row = 0; row < regionHeight; ++row) {
    const std::size_t pos = offset + static_cast<std::size_t>(row) * stride;
    if (std::memcmp(previous.data() + pos, current.data() + pos, rowBytes) != 0) return false;
  }
  return true;
}

}  // namespace otc::face
