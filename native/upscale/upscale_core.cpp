#include "upscale_core.hpp"
#include "parallel_for.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <stdexcept>

namespace otc::upscale {

bool needsRifeInterpolation(double sourceFps, double outputFps) {
  return outputFps > sourceFps + 1.0e-9;
}

double alignedInterpolationFps(double sourceFps, double outputFps, double durationSeconds) {
  if (!std::isfinite(sourceFps) || !std::isfinite(outputFps) ||
      !std::isfinite(durationSeconds) || sourceFps <= 0 || outputFps <= 0 || durationSeconds <= 0)
    throw std::invalid_argument("interpolation clocks must be finite and positive");
  const double multiple = std::round(outputFps / sourceFps);
  if (multiple < 1 || !std::isfinite(multiple)) return sourceFps;
  const double aligned = outputFps / multiple;
  const double relativeShift = std::abs(sourceFps / aligned - 1.0);
  // Container average rates can differ minutely from their nominal cadence.
  // Do not run UHD RIFE just to reconstruct an effectively original frame.
  // Both guards matter: preserve 29.97/59.94 and bound drift on long clips.
  return relativeShift <= 1.0e-4 && durationSeconds * relativeShift <= 0.001
      ? aligned : sourceFps;
}

std::uint64_t outputFrameCount(double durationSeconds, double outputFps) {
  if (!std::isfinite(durationSeconds) || !std::isfinite(outputFps) ||
      durationSeconds <= 0.0 || outputFps <= 0.0) {
    throw std::invalid_argument("duration and output fps must be finite and positive");
  }
  const long double product = static_cast<long double>(durationSeconds) *
                              static_cast<long double>(outputFps);
  if (!std::isfinite(product) || product > static_cast<long double>(10'000'000ULL)) {
    throw std::invalid_argument("requested output frame count exceeds the bounded limit");
  }
  // Decimal durations such as 0.1 are represented by binary doubles. Allow
  // only corresponding floating-point roundoff at an integer boundary.
  const long double roundoff =
      8.0L * static_cast<long double>(std::numeric_limits<double>::epsilon()) *
      std::max(1.0L, std::abs(product));
  const long double rounded = std::ceil(product - roundoff);
  if (rounded < 1.0L ||
      rounded > static_cast<long double>(std::numeric_limits<std::uint64_t>::max())) {
    throw std::invalid_argument("requested output frame count is out of range");
  }
  return static_cast<std::uint64_t>(rounded);
}

bool exactRgbEqual(int width, int height,
                   const std::vector<std::uint8_t>& first,
                   const std::vector<std::uint8_t>& second) {
  if (width <= 0 || height <= 0) return false;
  const auto maxSize = std::numeric_limits<std::size_t>::max();
  const auto w = static_cast<std::size_t>(width);
  const auto h = static_cast<std::size_t>(height);
  if (h > maxSize / w) return false;
  const auto pixels = w * h;
  if (pixels > maxSize / 3U) return false;
  const auto expected = pixels * 3U;
  return first.size() == expected && second.size() == expected && first == second;
}

std::vector<std::uint8_t> resizeRgbExact(int sourceWidth, int sourceHeight,
                                         const std::vector<std::uint8_t>& sourcePixels,
                                         int outputWidth, int outputHeight) {
  if (sourceWidth <= 0 || sourceHeight <= 0 || outputWidth <= 0 || outputHeight <= 0) {
    throw std::invalid_argument("resize dimensions must be positive");
  }
  const auto maxSize = std::numeric_limits<std::size_t>::max();
  const auto sw = static_cast<std::size_t>(sourceWidth);
  const auto sh = static_cast<std::size_t>(sourceHeight);
  const auto dw = static_cast<std::size_t>(outputWidth);
  const auto dh = static_cast<std::size_t>(outputHeight);
  if (sh > maxSize / sw || (sw * sh) > maxSize / 3U || sourcePixels.size() != sw * sh * 3U) {
    throw std::invalid_argument("resize source buffer does not match dimensions");
  }
  if (dh > maxSize / dw || (dw * dh) > maxSize / 3U) {
    throw std::invalid_argument("resize output dimensions overflow");
  }
  if (sourceWidth == outputWidth && sourceHeight == outputHeight) return sourcePixels;

  struct Coord final {
    int first;
    int second;
    double fraction;
  };
  const auto coord = [](int pos, int src, int dst) noexcept {
    const double t = (static_cast<double>(pos) + 0.5) * src / static_cast<double>(dst) - 0.5;
    const int a = std::clamp(static_cast<int>(std::floor(t)), 0, src - 1);
    return Coord{a, std::min(a + 1, src - 1), std::clamp(t - a, 0.0, 1.0)};
  };

  std::vector<Coord> columns(dw);
  for (int x = 0; x < outputWidth; ++x) columns[static_cast<std::size_t>(x)] = coord(x, sourceWidth, outputWidth);

  const std::size_t rowValues = dw * 3U;
  std::vector<std::uint8_t> result(dw * dh * 3U);
  const auto renderBand = [&](int yStart, int yEnd) {
    std::vector<double> cache[2] = {std::vector<double>(rowValues), std::vector<double>(rowValues)};
    int tags[2] = {-1, -1};
    const auto row = [&](int y) -> const double* {
      const int slot = y & 1;
      double* target = cache[slot].data();
      if (tags[slot] != y) {
        tags[slot] = y;
        const std::uint8_t* base = sourcePixels.data() + static_cast<std::size_t>(y) * sw * 3U;
        for (int x = 0; x < outputWidth; ++x) {
          const auto col = columns[static_cast<std::size_t>(x)];
          const std::size_t a = static_cast<std::size_t>(col.first) * 3U;
          const std::size_t b = static_cast<std::size_t>(col.second) * 3U;
          const std::size_t out = static_cast<std::size_t>(x) * 3U;
          const double inv = 1.0 - col.fraction;
          for (std::size_t c = 0U; c < 3U; ++c) {
            target[out + c] = base[a + c] * inv + base[b + c] * col.fraction;
          }
        }
      }
      return target;
    };
    for (int y = yStart; y < yEnd; ++y) {
      const auto yCoord = coord(y, sourceHeight, outputHeight);
      const double* top = row(yCoord.first);
      const double* bottom = row(yCoord.second);
      const double inv = 1.0 - yCoord.fraction;
      std::uint8_t* dst = result.data() + static_cast<std::size_t>(y) * rowValues;
      for (std::size_t i = 0U; i < rowValues; ++i) {
        const double value = top[i] * inv + bottom[i] * yCoord.fraction;
        const int truncated = static_cast<int>(value);
        dst[i] = static_cast<std::uint8_t>(
            std::clamp(truncated + (value - truncated >= 0.5 ? 1 : 0), 0, 255));
      }
    }
  };
  if (outputHeight >= 64 && dw * dh >= 262'144U) {
    constexpr std::size_t kBands = 4U;
    sharedCpuPool().parallelFor(kBands, [&](std::size_t band) {
      const int yStart = static_cast<int>((dh * band) / kBands);
      const int yEnd = static_cast<int>((dh * (band + 1U)) / kBands);
      renderBand(yStart, yEnd);
    });
  } else {
    renderBand(0, outputHeight);
  }
  return result;
}

}  // namespace otc::upscale
