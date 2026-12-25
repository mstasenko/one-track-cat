#pragma once

#include "flash_geometry.hpp"

#include <openvino/openvino.hpp>

#include <cstddef>

namespace otc::upscale {

enum class FlashLqRole { startup, prefix, suffix };

// Validate an authenticated, external-weight LQ graph before compilation.
// Dimensions describe the padded working frame, not the visible video crop.
// This function neither compiles a model nor queries a device.
void validateFlashLqModel(const ov::Model& model, FlashLqRole role,
                          std::size_t height, std::size_t width);

// Specialize a fresh authenticated UHD LQ model in memory for the canonical
// working geometry (returning untouched for 2176x3840).
void prepareFlashLqModel(ov::Model& model, FlashLqRole role,
                         const FlashGeometry& geometry);

}  // namespace otc::upscale
