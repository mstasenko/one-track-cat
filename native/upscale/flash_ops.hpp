#pragma once

#include <openvino/openvino.hpp>

#include <cstddef>
#include <memory>

namespace otc::upscale {

// Registers the fixed Flash attention/bridge custom-operation ABI.  Registration does not
// query a device, compile a model, or provide a numerical implementation.
void registerFlashOps(ov::Core& core);

// Select the raw-BF16 cross-cache payload layout for the fixed graph.  The
// default (packed=false) preserves the canonical bridge ABI; packed=true
// couples K/V bridge roles to the A770 loader and enables the precise kernel's
// packed path.  The model structure is validated before any attributes change.
void configureFlashCrossPacking(ov::Model& model, bool packed);

// Build the qualified C16/four-way split-key self-attention graph.  The model
// contains only static parameters and custom operations; it performs no Core,
// device, compilation, or inference work.  K/V and the ordered-ID capacity
// are the same bounded value, with raw BF16 bits carried in F16 ports.
std::shared_ptr<ov::Model> makeFlashSplitKeyAttentionModel(
    std::size_t maxKeys = 2550U, bool packedKv = false);

// Build the DG2 K/V packing model using the coalesced OtcPackKv custom kernel,
// packing only the active [0, live) key blocks while retaining the canonical
// [capacity, 128, 12, 128] raw-BF16 transport shape.
std::shared_ptr<ov::Model> makeFlashPackedKvModel(std::size_t maxKeys);

}  // namespace otc::upscale
