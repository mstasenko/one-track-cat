#pragma once

#include "flash_geometry.hpp"

#include <openvino/openvino.hpp>

#include <cstddef>

namespace otc::upscale {

enum class FlashEdgesRole { prefix, suffix };

// Validate one external-weight edge graph before compilation. Dimensions are
// the padded working frame; port names retain the literal plus_f4_3840x2176_
// prefix even for native geometries. Structural validation only.
void validateFlashEdgesModel(const ov::Model& model, FlashEdgesRole role,
                             std::size_t height, std::size_t width);

// Specialize a fresh authenticated UHD edge model in memory for the canonical
// working geometry (returning untouched for 2176x3840).
void prepareFlashEdgesModel(ov::Model& model, FlashEdgesRole role,
                            const FlashGeometry& geometry);

}  // namespace otc::upscale
