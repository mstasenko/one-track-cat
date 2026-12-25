#pragma once

#include "flash_decoder_frame.hpp"

#include <openvino/openvino.hpp>

#include <cstddef>

namespace otc::upscale {

enum class FlashDecoderRole { front, grow, frame };

// Validate the authenticated external-weight decoder ABI before compiling any
// request for the canonical working geometry.
void validateFlashDecoderModel(const ov::Model& model, FlashDecoderRole role,
                               std::size_t height, std::size_t width);

// Specialize a fresh authenticated UHD decoder model in memory for the given
// canonical decoder plan (returning untouched for 2176x3840).
void prepareFlashDecoderModel(ov::Model& model, FlashDecoderRole role,
                              const FlashDecoderPlan& plan);

}  // namespace otc::upscale
