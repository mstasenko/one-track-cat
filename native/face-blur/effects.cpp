#include "effects.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>

namespace otc::face {

namespace {

struct Pixel {
  std::uint8_t red;
  std::uint8_t green;
  std::uint8_t blue;
};

Box expand(const Box& box, float ratio, int width, int height) {
  const float boxWidth = std::max(1.0F, box.x2 - box.x1);
  const float boxHeight = std::max(1.0F, box.y2 - box.y1);
  return clipBox({box.x1 - boxWidth * ratio, box.y1 - boxHeight * ratio,
                  box.x2 + boxWidth * ratio, box.y2 + boxHeight * ratio}, width, height);
}

float outsideDistance(const Box& core, const Box& outer, float x, float y) {
  if (x >= core.x1 && x < core.x2 && y >= core.y1 && y < core.y2) return 0.0F;
  const float dx = std::max({core.x1 - x, 0.0F, x - core.x2});
  const float dy = std::max({core.y1 - y, 0.0F, y - core.y2});
  const float horizontalMargin = x < core.x1 ? std::max(core.x1 - outer.x1, 1.0F)
                                              : std::max(outer.x2 - core.x2, 1.0F);
  const float verticalMargin = y < core.y1 ? std::max(core.y1 - outer.y1, 1.0F)
                                            : std::max(outer.y2 - core.y2, 1.0F);
  const float normalizedX = dx / horizontalMargin;
  const float normalizedY = dy / verticalMargin;
  return std::clamp(std::sqrt(normalizedX * normalizedX + normalizedY * normalizedY), 0.0F, 1.0F);
}

float opacity(const Box& core, const Box& outer, int x, int y) {
  if (x >= static_cast<int>(std::floor(core.x1)) && x < static_cast<int>(std::ceil(core.x2)) &&
      y >= static_cast<int>(std::floor(core.y1)) && y < static_cast<int>(std::ceil(core.y2))) {
    return 1.0F;
  }
  const float fade = outsideDistance(core, outer, static_cast<float>(x) + 0.5F,
                                     static_cast<float>(y) + 0.5F);
  const float feather = 1.0F - fade * fade * (3.0F - 2.0F * fade);
  return std::clamp(feather, 0.0F, 1.0F);
}

std::size_t pixelOffset(int x, int y, int width) {
  return (static_cast<std::size_t>(y) * static_cast<std::size_t>(width) +
          static_cast<std::size_t>(x)) * 3U;
}

Pixel readPixel(const std::vector<std::uint8_t>& image, int x, int y, int width) {
  const std::size_t offset = pixelOffset(x, y, width);
  return {image[offset], image[offset + 1U], image[offset + 2U]};
}

void writeBlend(std::vector<std::uint8_t>& image, int x, int y, int width, Pixel replacement,
                float amount) {
  const std::size_t offset = pixelOffset(x, y, width);
  const float inverse = 1.0F - amount;
  image[offset] = static_cast<std::uint8_t>(std::lround(inverse * image[offset] + amount * replacement.red));
  image[offset + 1U] = static_cast<std::uint8_t>(
      std::lround(inverse * image[offset + 1U] + amount * replacement.green));
  image[offset + 2U] = static_cast<std::uint8_t>(
      std::lround(inverse * image[offset + 2U] + amount * replacement.blue));
}

void pixelateRegion(const std::vector<std::uint8_t>& source,
                    std::vector<std::uint8_t>& transformed,
                    const Box& region,
                    int width,
                    int height,
                    int block) {
  const int left = std::clamp(static_cast<int>(std::floor(region.x1)), 0, width - 1);
  const int right = std::clamp(static_cast<int>(std::ceil(region.x2)), left + 1, width);
  const int top = std::clamp(static_cast<int>(std::floor(region.y1)), 0, height - 1);
  const int bottom = std::clamp(static_cast<int>(std::ceil(region.y2)), top + 1, height);
  for (int blockTop = top; blockTop < bottom; blockTop += block) {
    for (int blockLeft = left; blockLeft < right; blockLeft += block) {
      const int blockRight = std::min(blockLeft + block, right);
      const int blockBottom = std::min(blockTop + block, bottom);
      std::uint64_t red = 0U;
      std::uint64_t green = 0U;
      std::uint64_t blue = 0U;
      std::uint64_t count = 0U;
      for (int y = blockTop; y < blockBottom; ++y) {
        for (int x = blockLeft; x < blockRight; ++x) {
          const Pixel pixel = readPixel(source, x, y, width);
          red += pixel.red;
          green += pixel.green;
          blue += pixel.blue;
          count += 1U;
        }
      }
      const Pixel average{static_cast<std::uint8_t>(red / count), static_cast<std::uint8_t>(green / count),
                          static_cast<std::uint8_t>(blue / count)};
      for (int y = blockTop; y < blockBottom; ++y) {
        for (int x = blockLeft; x < blockRight; ++x) {
          const std::size_t offset = pixelOffset(x, y, width);
          transformed[offset] = average.red;
          transformed[offset + 1U] = average.green;
          transformed[offset + 2U] = average.blue;
        }
      }
    }
  }
}

void blurRegion(const std::vector<std::uint8_t>& source,
                std::vector<std::uint8_t>& horizontal,
                std::vector<std::uint8_t>& blurred,
                const Box& region,
                int width,
                int height,
                int radius) {
  const int left = std::clamp(static_cast<int>(std::floor(region.x1)), 0, width - 1);
  const int right = std::clamp(static_cast<int>(std::ceil(region.x2)), left + 1, width);
  const int top = std::clamp(static_cast<int>(std::floor(region.y1)), 0, height - 1);
  const int bottom = std::clamp(static_cast<int>(std::ceil(region.y2)), top + 1, height);
  const int window = radius * 2 + 1;
  const std::uint32_t windowU32 = static_cast<std::uint32_t>(window);
  for (int y = top; y < bottom; ++y) {
    std::uint32_t red = 0U;
    std::uint32_t green = 0U;
    std::uint32_t blue = 0U;
    for (int dx = -radius; dx <= radius; ++dx) {
      const Pixel pixel = readPixel(source, std::clamp(left + dx, left, right - 1), y, width);
      red += pixel.red;
      green += pixel.green;
      blue += pixel.blue;
    }
    const std::size_t rowBase = static_cast<std::size_t>(y) * static_cast<std::size_t>(width);
    for (int x = left; x < right; ++x) {
      if (x != left) {
        const Pixel leaving = readPixel(source, std::clamp(x - radius - 1, left, right - 1), y, width);
        const Pixel entering = readPixel(source, std::clamp(x + radius, left, right - 1), y, width);
        red = red - leaving.red + entering.red;
        green = green - leaving.green + entering.green;
        blue = blue - leaving.blue + entering.blue;
      }
      const std::size_t offset = (rowBase + static_cast<std::size_t>(x)) * 3U;
      horizontal[offset] = static_cast<std::uint8_t>(red / windowU32);
      horizontal[offset + 1U] = static_cast<std::uint8_t>(green / windowU32);
      horizontal[offset + 2U] = static_cast<std::uint8_t>(blue / windowU32);
    }
  }
  // Contiguous row-wise rolling vertical sums eliminate column-stride cache misses.
  // With the 100k dimension bound, max window is 32,005 and 255*32,005 < 2^23 << 2^32.
  const std::size_t span = static_cast<std::size_t>(right - left) * 3U;
  thread_local std::vector<std::uint32_t> columnSums;
  columnSums.assign(span, 0U);
  for (int dy = -radius; dy <= radius; ++dy) {
    const std::size_t rowOffset = (static_cast<std::size_t>(std::clamp(top + dy, top, bottom - 1)) *
                                   static_cast<std::size_t>(width) + static_cast<std::size_t>(left)) * 3U;
    const std::uint8_t* row = horizontal.data() + rowOffset;
    for (std::size_t i = 0U; i < span; ++i) columnSums[i] += row[i];
  }
  for (int y = top; y < bottom; ++y) {
    const std::size_t destOffset = (static_cast<std::size_t>(y) * static_cast<std::size_t>(width) +
                                    static_cast<std::size_t>(left)) * 3U;
    if (y != top) {
      const std::size_t leaveOffset = (static_cast<std::size_t>(std::clamp(y - radius - 1, top, bottom - 1)) *
                                       static_cast<std::size_t>(width) + static_cast<std::size_t>(left)) * 3U;
      const std::size_t enterOffset = (static_cast<std::size_t>(std::clamp(y + radius, top, bottom - 1)) *
                                       static_cast<std::size_t>(width) + static_cast<std::size_t>(left)) * 3U;
      const std::uint8_t* leaving = horizontal.data() + leaveOffset;
      const std::uint8_t* entering = horizontal.data() + enterOffset;
      for (std::size_t i = 0U; i < span; ++i) {
        columnSums[i] = columnSums[i] - leaving[i] + entering[i];
      }
    }
    std::uint8_t* dst = blurred.data() + destOffset;
    for (std::size_t i = 0U; i < span; ++i) {
      dst[i] = static_cast<std::uint8_t>(columnSums[i] / windowU32);
    }
  }
}

}  // namespace

void renderEffects(std::vector<std::uint8_t>& rgb,
                   int width,
                   int height,
                   const std::vector<Box>& boxes,
                   int style,
                   float strength) {
  if (width <= 0 || height <= 0 || rgb.size() != static_cast<std::size_t>(width) *
                                                     static_cast<std::size_t>(height) * 3U ||
      boxes.empty()) {
    return;
  }
  const float boundedStrength = std::clamp(strength, 0.0F, 1.0F);
  // Reuse scratch across frames. Only multi-box frames need a full original
  // snapshot to preserve overlapping-face behavior; a single box filters before blending.
  thread_local std::vector<std::uint8_t> source;
  thread_local std::vector<std::uint8_t> transformed;
  thread_local std::vector<std::uint8_t> horizontal;
  const bool needsSnapshot = boxes.size() > 1U && (style == 0 || style == 1);
  if (needsSnapshot) source = rgb;
  if (style == 0 || style == 1) transformed.resize(rgb.size());
  if (style == 1) horizontal.resize(rgb.size());
  const std::vector<std::uint8_t>& readSource = needsSnapshot ? source : rgb;
  for (const Box& rawBox : boxes) {
    const Box detectorBox = clipBox(rawBox, width, height);
    if (!validBox(detectorBox)) continue;
    const Box core = expand(detectorBox, 0.15F, width, height);
    if (!validBox(core)) continue;
    const Box outer = expand(core, 0.12F + 0.16F * boundedStrength, width, height);
    const int left = std::clamp(static_cast<int>(std::floor(outer.x1)), 0, width - 1);
    const int right = std::clamp(static_cast<int>(std::ceil(outer.x2)), left + 1, width);
    const int top = std::clamp(static_cast<int>(std::floor(outer.y1)), 0, height - 1);
    const int bottom = std::clamp(static_cast<int>(std::ceil(outer.y2)), top + 1, height);
    const float faceSize = std::min(core.x2 - core.x1, core.y2 - core.y1);
    const int block = std::max(3, 3 + static_cast<int>(std::lround(faceSize * (0.08F + 0.16F * boundedStrength))));
    const int radius = std::max(2, 2 + static_cast<int>(std::lround(faceSize * (0.06F + 0.10F * boundedStrength))));
    if (style == 0) pixelateRegion(readSource, transformed, outer, width, height, block);
    else if (style == 1) blurRegion(readSource, horizontal, transformed, outer, width, height, radius);
    for (int y = top; y < bottom; ++y) {
      for (int x = left; x < right; ++x) {
        const float amount = opacity(core, outer, x, y);
        if (amount <= 0.0F) continue;
        Pixel replacement{0U, 0U, 0U};
        if (style == 0 || style == 1) replacement = readPixel(transformed, x, y, width);
        if (amount >= 1.0F) {
          const std::size_t offset = pixelOffset(x, y, width);
          rgb[offset] = replacement.red;
          rgb[offset + 1U] = replacement.green;
          rgb[offset + 2U] = replacement.blue;
        } else {
          writeBlend(rgb, x, y, width, replacement, amount);
        }
      }
    }
  }
}

}  // namespace otc::face
