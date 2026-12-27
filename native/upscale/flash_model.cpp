#include "flash_model.hpp"

#include <openvino/core/rt_info.hpp>
#include <openvino/op/abs.hpp>
#include <openvino/op/constant.hpp>
#include <openvino/op/convert.hpp>
#include <openvino/op/less_eq.hpp>
#include <openvino/op/minimum.hpp>
#include <openvino/op/parameter.hpp>
#include <openvino/op/reduce_min.hpp>
#include <openvino/op/result.hpp>

#include <array>
#include <cstdint>
#include <limits>
#include <map>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>

namespace otc::upscale {

namespace {

void requireStructural(bool condition, const char* message) {
  if (!condition) throw std::runtime_error(std::string("FlashVSR+ structural model: ") + message);
}

void validateFiniteShape(const ov::Shape& shape) {
  if (shape.empty()) throw std::invalid_argument("FlashVSR+ finite check requires non-scalar data");
  std::size_t elements = 1;
  for (const auto dimension : shape) {
    if (!dimension) throw std::invalid_argument("FlashVSR+ finite check requires nonempty data");
    if (elements > std::numeric_limits<std::size_t>::max() / dimension)
      throw std::invalid_argument("FlashVSR+ finite check shape element count overflows");
    elements *= dimension;
  }
  if (elements > std::numeric_limits<std::size_t>::max() / sizeof(std::uint16_t))
    throw std::invalid_argument("FlashVSR+ finite check BF16 byte extent overflows");
}

std::shared_ptr<ov::op::v0::Result> makeFiniteResult(const ov::ParameterVector& parameters) {
  // BF16 data stays in its original domain, including values beyond FP16's
  // range. Only the exact Boolean 0/1 mask becomes F16. ReduceMin uses the
  // plugin's staged scalar reduction; ReduceLogicalAnd scans a full UHD cache
  // monolithically and is dramatically slower on this pinned GPU build.
  const std::array<std::uint16_t, 1> maximum{{0x7f7f}};
  const auto bound = std::make_shared<ov::op::v0::Constant>(ov::element::bf16, ov::Shape{}, maximum.data());
  std::shared_ptr<ov::Node> allFinite;
  for (const auto& parameter : parameters) {
    const auto absolute = std::make_shared<ov::op::v0::Abs>(parameter);
    const auto finite = std::make_shared<ov::op::v1::LessEqual>(absolute, bound);
    const auto mask = std::make_shared<ov::op::v0::Convert>(finite, ov::element::f16);
    std::vector<std::int64_t> axes;
    for (std::size_t axis = 0; axis < parameter->get_shape().size(); ++axis)
      axes.push_back(static_cast<std::int64_t>(axis));
    const auto indices = ov::op::v0::Constant::create(ov::element::i64, {axes.size()}, axes);
    const auto reduced = std::make_shared<ov::op::v1::ReduceMin>(mask, indices, false);
    if (allFinite) allFinite = std::make_shared<ov::op::v1::Minimum>(allFinite, reduced);
    else allFinite = reduced;
  }
  if (!allFinite) throw std::invalid_argument("FlashVSR+ finite check requires data Results");
  const auto result = std::make_shared<ov::op::v0::Result>(allFinite);
  result->set_friendly_name("finite");
  result->output(0).get_tensor().set_names({"finite"});
  return result;
}

std::shared_ptr<ov::op::v0::Parameter> makeBf16Parameter(const std::string& name,
                                                         const ov::Shape& shape) {
  auto param = std::make_shared<ov::op::v0::Parameter>(ov::element::bf16, shape);
  param->set_friendly_name(name);
  param->output(0).get_tensor().set_names({name});
  return param;
}

std::shared_ptr<ov::Model> makeFiniteCheckModel(ov::ParameterVector parameters) {
  auto result = makeFiniteResult(parameters);
  return std::make_shared<ov::Model>(ov::ResultVector{std::move(result)},
                                      std::move(parameters), "flash_bf16_output_check");
}

struct VerifiedConstantSite final {
  std::shared_ptr<ov::op::v0::Constant> constant;
  ov::Input<ov::Node> edge;
  const FlashConstantEdit* edit = nullptr;
};

std::vector<VerifiedConstantSite> findConstantSites(
    ov::Model& model,
    const std::vector<FlashConstantEdit>& edits,
    bool matchTarget) {
  std::map<std::string, const FlashConstantEdit*> byName;
  for (const auto& edit : edits) {
    requireStructural(edit.friendlyName && edit.consumerType &&
                          !edit.expected.empty() && edit.target.size() == edit.expected.size(),
                      "spatial edit specification is invalid");
    requireStructural(byName.emplace(edit.friendlyName, &edit).second,
                      "duplicate spatial edit site name");
  }
  std::vector<VerifiedConstantSite> sites;
  sites.reserve(edits.size());
  std::set<std::string> seen;
  for (const auto& node : model.get_ordered_ops()) {
    const auto name = node->get_friendly_name();
    const auto found = byName.find(name);
    if (found == byName.end()) continue;
    const auto* edit = found->second;
    const auto& vector = matchTarget ? edit->target : edit->expected;
    const auto constant = std::dynamic_pointer_cast<ov::op::v0::Constant>(node);
    requireStructural(constant && constant->get_element_type() == ov::element::i64 &&
                          constant->get_shape() == ov::Shape{vector.size()} &&
                          constant->cast_vector<std::int64_t>() == vector,
                      "spatial Constant pattern differs");
    const auto edges = constant->output(0).get_target_inputs();
    requireStructural(edges.size() == 1U, "spatial Constant must have one consumer");
    const auto edge = *edges.begin();
    requireStructural(edge.get_index() == edit->consumerInputIndex &&
                          std::string(edge.get_node()->get_type_name()) == edit->consumerType,
                      "spatial Constant consumer differs");
    requireStructural(seen.insert(name).second, "duplicate spatial Constant in model");
    sites.push_back({constant, edge, edit});
  }
  requireStructural(sites.size() == edits.size(), "missing spatial Constant site");
  return sites;
}

}  // namespace

void applyFlashSpatialEdits(ov::Model& model,
                            const FlashPorts& expectedSourceInputs,
                            const FlashPorts& expectedSourceOutputs,
                            const FlashPorts& targetInputs,
                            const FlashPorts& targetOutputs,
                            const std::vector<FlashConstantEdit>& edits) {
  validateFlashStructuralModel(model, expectedSourceInputs, expectedSourceOutputs);
  const auto sites = findConstantSites(model, edits, false);
  bool anyChanged = expectedSourceInputs != targetInputs ||
                    expectedSourceOutputs != targetOutputs;
  for (const auto& edit : edits)
    anyChanged = anyChanged || edit.target != edit.expected;
  if (!anyChanged) return;

  for (const auto& parameter : model.get_parameters()) {
    const auto name = parameter->output(0).get_any_name();
    requireStructural(targetInputs.find(name) != targetInputs.end(),
                      "target input contract missing Parameter");
  }

  const auto originalOpCount = model.get_ordered_ops().size();
  for (const auto& site : sites) {
    if (site.edit->target == site.edit->expected) continue;
    auto replacement = ov::op::v0::Constant::create(
        ov::element::i64, ov::Shape{site.edit->target.size()}, site.edit->target);
    replacement->set_friendly_name(site.constant->get_friendly_name());
    ov::copy_runtime_info(site.constant, replacement);
    auto edge = site.edge;
    edge.replace_source_output(replacement->output(0));
  }
  for (const auto& parameter : model.get_parameters()) {
    const auto& targetShape = targetInputs.at(parameter->output(0).get_any_name()).second;
    if (targetShape != parameter->get_shape())
      parameter->set_partial_shape(ov::PartialShape(targetShape));
  }
  model.validate_nodes_and_infer_types();
  requireStructural(model.get_ordered_ops().size() == originalOpCount,
                    "spatial specialization altered operation count");
  for (const auto& node : model.get_ordered_ops()) {
    for (const auto& output : node->outputs()) {
      requireStructural(output.get_partial_shape().is_static() &&
                            ov::shape_size(output.get_shape()) > 0U,
                        "spatial specialization produced dynamic or empty output");
    }
  }
  validateFlashStructuralModel(model, targetInputs, targetOutputs);
  (void)findConstantSites(model, edits, true);
}

void validateFlashStructuralModel(const ov::Model& model,
                                  const FlashPorts& expectedInputs,
                                  const FlashPorts& expectedOutputs) {
  validateFlashPorts(model.inputs(), expectedInputs);
  validateFlashPorts(model.outputs(), expectedOutputs);

  for (const auto& input : model.inputs())
    requireStructural(input.get_node()->get_type_name() == std::string("Parameter"),
                      "all inputs must be Parameters");
  for (const auto& output : model.outputs())
    requireStructural(output.get_node()->get_type_name() == std::string("Result"),
                      "all outputs must be ordinary Results");
  requireStructural(model.get_variables().empty() && model.get_sinks().empty(),
                    "hidden state is not allowed");

  std::size_t constantBytes = 0;
  for (const auto& node : model.get_ordered_ops()) {
    const auto type = std::string(node->get_type_name());
    requireStructural(type != "ReadValue" && type != "Assign",
                      "state operations are not allowed");
    for (const auto& output : node->outputs()) {
      if (output.get_element_type() != ov::element::f16) continue;
      // These custom operations carry BF16 bits in F16-shaped storage, never
      // numeric FP16 values. Keep both ends inside that transport boundary.
      requireStructural(type == "OtcCrossQPack" || type == "OtcCrossKVPack" ||
                            type == "OtcCrossPreciseXmx",
                        "numeric FP16 intermediates are not allowed");
      for (const auto& input : output.get_target_inputs()) {
        const std::string consumer = input.get_node()->get_type_name();
        requireStructural(consumer == "OtcCrossPreciseXmx" || consumer == "OtcCrossContextUnpack",
                          "raw BF16 transport escapes into numeric FP16 operations");
      }
    }
    if (const auto constant = std::dynamic_pointer_cast<ov::op::v0::Constant>(node)) {
      const auto bytes = constant->get_byte_size();
      requireStructural(bytes <= 4U * 1024U &&
                            constantBytes <= 64U * 1024U - bytes,
                        "structural Constant exceeds the fixed bound");
      constantBytes += bytes;
    }
  }
}

std::shared_ptr<ov::Model> makeFlashBf16OutputCheck(const ov::Model& dataModel) {
  ov::ParameterVector parameters;
  std::set<std::string> names;
  for (const auto& output : dataModel.outputs()) {
    if (output.get_names().size() != 1 || output.get_any_name() == "finite" ||
        !names.insert(output.get_any_name()).second ||
        !std::dynamic_pointer_cast<const ov::op::v0::Result>(output.get_node_shared_ptr()) ||
        output.get_element_type() != ov::element::bf16 ||
        !output.get_partial_shape().is_static())
      throw std::invalid_argument("FlashVSR+ finite check requires canonical static BF16 Results");
    const auto shape = output.get_shape();
    validateFiniteShape(shape);
    parameters.push_back(makeBf16Parameter(output.get_any_name(), shape));
  }
  return makeFiniteCheckModel(std::move(parameters));
}

std::shared_ptr<ov::Model> makeFlashBf16OutputCheck(const ov::Shape& shape) {
  validateFiniteShape(shape);
  return makeFiniteCheckModel(ov::ParameterVector{makeBf16Parameter("data", shape)});
}

std::shared_ptr<ov::Model> makeFlashBf16BatchOutputCheck(const ov::Shape& shape, std::size_t count) {
  validateFiniteShape(shape);
  if (count == 0U) throw std::invalid_argument("FlashVSR+ batch finite check requires count > 0");
  ov::ParameterVector parameters;
  parameters.reserve(count);
  for (std::size_t i = 0U; i < count; ++i)
    parameters.push_back(makeBf16Parameter("d" + std::to_string(i), shape));
  return makeFiniteCheckModel(std::move(parameters));
}

} // namespace otc::upscale
