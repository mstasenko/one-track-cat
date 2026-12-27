#pragma once

#include "flash_stage.hpp"

#include <openvino/openvino.hpp>

#include <cstddef>
#include <cstdint>
#include <memory>
#include <vector>

namespace otc::upscale {

struct FlashConstantEdit final {
  const char* friendlyName = nullptr;
  const char* consumerType = nullptr;
  std::size_t consumerInputIndex = 0U;
  std::vector<std::int64_t> expected;
  std::vector<std::int64_t> target;
};

// Shared fixed hygiene for the stateless external-weight graphs. Raw F16
// storage is confined to the registered bit-preserving attention transport;
// numeric F16 operations are rejected. Role
// validators construct their exact contracts and retain any role-specific
// friendly-name/topology checks around this common guard.
void validateFlashStructuralModel(const ov::Model& model,
                                  const FlashPorts& expectedInputs,
                                  const FlashPorts& expectedOutputs);

// Specialize one fresh authenticated spatial graph in memory after validating
// its complete original contract and every exact named i64 Constant site.
// Identical source/target contracts return untouched; any drift throws before
// mutating the model.
void applyFlashSpatialEdits(ov::Model& model,
                            const FlashPorts& expectedSourceInputs,
                            const FlashPorts& expectedSourceOutputs,
                            const FlashPorts& targetInputs,
                            const FlashPorts& targetOutputs,
                            const std::vector<FlashConstantEdit>& edits);

// Check completed BF16 output roots in a separate, weight-free request. The
// data model is never mutated: an inline predicate fanout prevents the pinned
// GPU plugin from publishing the LQ cache Results into their bound buffers.
std::shared_ptr<ov::Model> makeFlashBf16OutputCheck(const ov::Model& dataModel);

// Build the same one-input checker for a single caller-owned BF16 data root.
// This overload is used to keep large output checks independent and bounded.
std::shared_ptr<ov::Model> makeFlashBf16OutputCheck(const ov::Shape& shape);
std::shared_ptr<ov::Model> makeFlashBf16BatchOutputCheck(const ov::Shape& shape, std::size_t count);

}  // namespace otc::upscale
