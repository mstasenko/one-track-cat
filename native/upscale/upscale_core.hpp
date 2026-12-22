#pragma once

#include <cstdint>
#include <vector>

namespace otc::upscale {

std::uint64_t outputFrameCount(double durationSeconds, double outputFps);

// Align nearly identical clocks only when the entire clip shifts by <=1 ms.
// Input ownership/frame counts still follow the original source rate.
double alignedInterpolationFps(double sourceFps, double outputFps, double durationSeconds);

// A higher output clock needs intermediate frames; UI eligibility is separate.
bool needsRifeInterpolation(double sourceFps, double outputFps);

bool exactRgbEqual(int width, int height,
                   const std::vector<std::uint8_t>& first,
                   const std::vector<std::uint8_t>& second);

// Exact double bilinear resize using a two-row horizontal cache.
std::vector<std::uint8_t> resizeRgbExact(int sourceWidth, int sourceHeight,
                                         const std::vector<std::uint8_t>& sourcePixels,
                                         int outputWidth, int outputHeight);

}  // namespace otc::upscale
