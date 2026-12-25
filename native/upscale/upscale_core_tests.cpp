#include "upscale_core.hpp"

#include <algorithm>
#include <array>
#include <cstdint>
#include <cmath>
#include <functional>
#include <iostream>
#include <limits>
#include <random>
#include <stdexcept>
#include <vector>

namespace {

void require(bool condition, const char* message) {
  if (!condition) throw std::runtime_error(message);
}

void rejects(const std::function<void()>& call) {
  bool rejected = false;
  try {
    call();
  } catch (const std::exception&) {
    rejected = true;
  }
  require(rejected, "expected rejection");
}

std::vector<std::uint8_t> resizeReference(int sw, int sh,
                                          const std::vector<std::uint8_t>& src,
                                          int dw, int dh) {
  std::vector<std::uint8_t> out(static_cast<std::size_t>(dw) * static_cast<std::size_t>(dh) * 3U);
  for (int y = 0; y < dh; ++y) {
    const double sy = (static_cast<double>(y) + 0.5) * sh / static_cast<double>(dh) - 0.5;
    const int y0 = std::clamp(static_cast<int>(std::floor(sy)), 0, sh - 1);
    const int y1 = std::clamp(y0 + 1, 0, sh - 1);
    const double fy = std::clamp(sy - y0, 0.0, 1.0);
    for (int x = 0; x < dw; ++x) {
      const double sx = (static_cast<double>(x) + 0.5) * sw / static_cast<double>(dw) - 0.5;
      const int x0 = std::clamp(static_cast<int>(std::floor(sx)), 0, sw - 1);
      const int x1 = std::clamp(x0 + 1, 0, sw - 1);
      const double fx = std::clamp(sx - x0, 0.0, 1.0);
      const auto dst = (static_cast<std::size_t>(y) * dw + x) * 3U;
      const auto a = (static_cast<std::size_t>(y0) * sw + x0) * 3U;
      const auto b = (static_cast<std::size_t>(y0) * sw + x1) * 3U;
      const auto c = (static_cast<std::size_t>(y1) * sw + x0) * 3U;
      const auto d = (static_cast<std::size_t>(y1) * sw + x1) * 3U;
      for (int ch = 0; ch < 3; ++ch) {
        const double top = src[a + ch] * (1.0 - fx) + src[b + ch] * fx;
        const double bottom = src[c + ch] * (1.0 - fx) + src[d + ch] * fx;
        out[dst + ch] = static_cast<std::uint8_t>(
            std::clamp(std::lround(top * (1.0 - fy) + bottom * fy), 0L, 255L));
      }
    }
  }
  return out;
}

}  // namespace

int main() {
  using otc::upscale::exactRgbEqual;
  using otc::upscale::outputFrameCount;
  using otc::upscale::alignedInterpolationFps;
  using otc::upscale::needsRifeInterpolation;
  using otc::upscale::resizeRgbExact;

  require(alignedInterpolationFps(30.000845094228005, 60, 17.30411991549296) == 30,
          "near-30 source avoids redundant RIFE");
  require(alignedInterpolationFps(29.9999, 60, 30) == 30, "near-30 lower clock");
  require(alignedInterpolationFps(59.9999, 60, 30) == 60, "near-60 needs no RIFE");
  require(alignedInterpolationFps(24.0001, 72, 30) == 24, "integer triple cadence");
  for (double rate : {29.97, 30000.0 / 1001.0, 59.94, 60000.0 / 1001.0, 24.0, 25.0})
    require(alignedInterpolationFps(rate, 60, 30) == rate, "preserve intentional frame rate");
  require(alignedInterpolationFps(30.000845094228005, 60, 300) == 30.000845094228005,
          "long clip must not exceed one millisecond drift");
  require(alignedInterpolationFps(30, 60, 3600) == 30, "exact cadence unchanged");
  for (double bad : {0.0, -1.0, std::numeric_limits<double>::infinity(),
                     std::numeric_limits<double>::quiet_NaN()}) {
    rejects([&] { (void)alignedInterpolationFps(bad, 60, 1); });
    rejects([&] { (void)alignedInterpolationFps(30, bad, 1); });
    rejects([&] { (void)alignedInterpolationFps(30, 60, bad); });
  }

  for (double rate : {24.0, 29.97, 30.0, 49.999, 50.0, std::nextafter(50.0, 60.0),
                      50.426654053916, 51.06664065180121, 55.0, 56.88029616158317, 59.0, 59.94})
    require(needsRifeInterpolation(rate, 60), "RIFE for every source rate below 60 fps");
  for (double rate : {60.0, 120.0})
    require(!needsRifeInterpolation(rate, 60), "do not interpolate unchanged or lower output rates");
  require(needsRifeInterpolation(59, 120), "other higher output rates still interpolate");
  require(!needsRifeInterpolation(30, 30), "unchanged rate requires no interpolation");
  require(outputFrameCount(1.0, 60.0) == 60U, "60 fps count");
  require(outputFrameCount(1.0, 30.0) == 30U, "30 fps count");
  require(outputFrameCount(0.1, 30.0) == 3U, "decimal count");
  require(outputFrameCount(0.1, 60.0) == 6U, "decimal 60 fps count");
  require(outputFrameCount(0.3, 30.0) == 9U, "decimal boundary count");
  require(outputFrameCount(0.1, 29.97) == 3U, "fractional fps count");
  require(outputFrameCount(0.1, 59.94) == 6U, "fractional 60 fps count");
  require(outputFrameCount(1.0 / 60.0, 60.0) == 1U, "integer roundoff");
  require(outputFrameCount(0.1001, 30.0) == 4U, "fractional frame ceiling");
  rejects([] { (void)outputFrameCount(0.0, 30.0); });
  rejects([] { (void)outputFrameCount(1.0, 0.0); });
  rejects([] { (void)outputFrameCount(-1.0, 30.0); });
  rejects([] { (void)outputFrameCount(1.0, -30.0); });
  rejects([] { (void)outputFrameCount(std::numeric_limits<double>::quiet_NaN(), 30.0); });
  rejects([] { (void)outputFrameCount(1.0, std::numeric_limits<double>::infinity()); });
  rejects([] { (void)outputFrameCount(10'000'001.0, 1.0); });
  rejects([] { (void)outputFrameCount(std::numeric_limits<double>::max(), 2.0); });

  const std::vector<std::uint8_t> rgb{0U, 1U, 2U, 3U, 4U, 5U,
                                      6U, 7U, 8U, 9U, 10U, 11U};
  require(exactRgbEqual(2, 2, rgb, rgb), "equal RGB frame");
  auto changed = rgb;
  changed.back() ^= 1U;
  require(!exactRgbEqual(2, 2, rgb, changed), "changed RGB frame");
  require(!exactRgbEqual(2, 2, rgb, std::vector<std::uint8_t>(11U)), "short RGB frame");
  require(!exactRgbEqual(2, 2, rgb, std::vector<std::uint8_t>(13U)), "long RGB frame");
  require(!exactRgbEqual(0, 2, rgb, rgb), "zero width");
  require(!exactRgbEqual(2, 0, rgb, rgb), "zero height");
  require(!exactRgbEqual(-2, 2, rgb, rgb), "negative width");
  require(!exactRgbEqual(2, -2, rgb, rgb), "negative height");
  // This must fail by shape/size validation without attempting a giant
  // allocation. On 32-bit hosts it also exercises checked multiplication.
  require(!exactRgbEqual(std::numeric_limits<int>::max(),
                         std::numeric_limits<int>::max(), {}, {}),
          "oversized RGB shape");

  // Verify two-row cached bilinear resize matches the scalar double reference
  // bit-for-bit across odd, even, edge, downscale, and 1440p->UHD sizes.
  std::mt19937 gen(1);
  for (const auto& shape : std::array<std::array<int, 4>, 7>{{
           {1, 1, 3, 5}, {9, 5, 3, 7}, {641, 383, 1280, 720},
           {1280, 720, 3840, 2160}, {1920, 1080, 3840, 2160},
           {2560, 1440, 3840, 2160}, {3840, 2160, 2560, 1440}}}) {
    std::vector<std::uint8_t> src(static_cast<std::size_t>(shape[0]) *
                                  static_cast<std::size_t>(shape[1]) * 3U);
    for (auto& value : src) value = static_cast<std::uint8_t>(gen() & 0xffU);
    const auto expected = resizeReference(shape[0], shape[1], src, shape[2], shape[3]);
    const auto actual = resizeRgbExact(shape[0], shape[1], src, shape[2], shape[3]);
    require(actual == expected, "resizeRgbExact differs from reference");
  }
  const std::vector<std::uint8_t> allZero(4U * 4U * 3U, 0U);
  const std::vector<std::uint8_t> allMax(4U * 4U * 3U, 255U);
  require(resizeRgbExact(4, 4, allZero, 7, 9) == std::vector<std::uint8_t>(7U * 9U * 3U, 0U),
          "all-zero resize");
  require(resizeRgbExact(4, 4, allMax, 7, 9) == std::vector<std::uint8_t>(7U * 9U * 3U, 255U),
          "all-255 resize");
  require(resizeRgbExact(2, 2, rgb, 2, 2) == rgb, "same-size resize");
  rejects([&] { (void)resizeRgbExact(0, 2, rgb, 2, 2); });
  rejects([&] { (void)resizeRgbExact(2, 2, std::vector<std::uint8_t>(11U), 4, 4); });
  rejects([&] { (void)resizeRgbExact(2, 2, rgb, 0, 4); });

  std::cout << "otc-upscale-core-tests: ok\n";
  return 0;
}
