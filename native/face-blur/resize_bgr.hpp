#pragma once

#include <cstdint>
#include <vector>

namespace otc::face {

inline constexpr int faceModelSize = 640;

void resizeBgr(const std::vector<std::uint8_t>& rgb,
              int width,
              int height,
              float* destination);

// Stride-aware region resize skipping full-tile copies during detail scanning.
void resizeBgrRegion(const std::vector<std::uint8_t>& rgb,
                     int frameWidth,
                     int frameHeight,
                     int regionX,
                     int regionY,
                     int regionWidth,
                     int regionHeight,
                     float* destination);

// Exact row-by-row byte comparison for a strided RGB tile (early-out on first diff).
bool regionBytesEqual(const std::vector<std::uint8_t>& previous,
                      const std::vector<std::uint8_t>& current,
                      int frameWidth,
                      int frameHeight,
                      int regionX,
                      int regionY,
                      int regionWidth,
                      int regionHeight);

}  // namespace otc::face
