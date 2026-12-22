#include "flash_attention_session.hpp"

#include "flash-assets/flash_attention_assets.hpp"
#include "flash_mask.hpp"
#include "flash_model.hpp"
#include "flash_ops.hpp"
#include "verified_kernel_files.hpp"

#include <openvino/runtime/intel_gpu/remote_properties.hpp>
#include <openvino/opsets/opset13.hpp>

#include <algorithm>
#include <limits>
#include <stdexcept>

namespace otc::upscale {
namespace {

constexpr std::size_t kHeads = 12U, kWindow = 128U, kChannels = 1536U;
constexpr std::size_t kQueries = 16U, kSlab = 32U;
const ov::Shape kQueryShape{kHeads, kQueries, kWindow, kWindow};
const ov::Shape kKvSlab{kSlab, kWindow, kHeads, kWindow};

// Arrange raw BF16 words for the capability-selected scalar subgroup path,
// once per layer.
// The attention ports retain their canonical shape; their payload is opaque.
std::shared_ptr<ov::Model> makePackedKv(std::size_t capacity) {
  using namespace ov::opset13;
  const ov::Shape shape{capacity, kWindow, kHeads, kWindow};
  ov::ParameterVector inputs;
  ov::OutputVector outputs;
  for (bool isK : {true, false}) {
    const std::string name = isK ? "K" : "V";
    auto input = std::make_shared<Parameter>(ov::element::f16, shape);
    input->output(0).get_tensor().set_names({name});
    inputs.push_back(input);
    const std::vector<std::int64_t> split = isK
        ? std::vector<std::int64_t>{static_cast<std::int64_t>(capacity), 16, 8, 12, 8, 8, 2}
        : std::vector<std::int64_t>{static_cast<std::int64_t>(capacity), 8, 8, 2, 12, 16, 8};
    const std::vector<std::int64_t> order = isK
        ? std::vector<std::int64_t>{3, 0, 1, 4, 5, 2, 6}
        : std::vector<std::int64_t>{4, 0, 1, 5, 2, 6, 3};
    auto divided = std::make_shared<Reshape>(input,
        Constant::create(ov::element::i64, {split.size()}, split), false);
    auto transposed = std::make_shared<Transpose>(divided,
        Constant::create(ov::element::i64, {order.size()}, order));
    auto packed = std::make_shared<Reshape>(transposed,
        Constant::create(ov::element::i64, {shape.size()}, shape), false);
    auto result = std::make_shared<Result>(packed);
    result->output(0).get_tensor().set_names({name + "packed"});
    outputs.push_back(result);
  }
  return std::make_shared<ov::Model>(outputs, inputs, "flash_pack_kv");
}

void require(bool value, const char* message) {
  if (!value) throw std::runtime_error(std::string("FlashVSR+ attention: ") + message);
}

std::size_t checkedWindows(std::size_t spatial) {
  // The qualified split kernel has 2550 key slots: three retained temporal
  // groups plus two current groups. This also bounds all host arithmetic.
  require(spatial > 0U && spatial <= 510U, "spatial window count is outside the qualified bound");
  return spatial;
}

void requireSlab(std::size_t start, std::size_t count, std::size_t total) {
  require(count > 0U && count <= kSlab && start < total && start % kSlab == 0U &&
              count <= total - start && (count == kSlab || start + count == total),
          "slabs must be aligned 32-window ranges with only a short terminal tail");
}

ov::RemoteTensor windowRoi(const ov::Tensor& root, std::size_t start, std::size_t count) {
  const auto shape = root.get_shape();
  require(shape.size() == 4U && start < shape[0] && count > 0U && count <= shape[0] - start,
          "K/V copy range differs");
  return ov::RemoteTensor(root.as<ov::RemoteTensor>(), {start, 0U, 0U, 0U},
                         {start + count, shape[1], shape[2], shape[3]});
}

// Import the exact pointer, NOT the allocation parameter map. Reusing a
// USM_DEVICE_BUFFER map allocates unrelated storage in the pinned plugin.
// This temporary non-owning view never enters FlashGpuStage. The complete
// owning root remains alive through the synchronous copy; no numeric F16
// conversion, detached alias, or untrusted pointer crosses this boundary.
ov::RemoteTensor rawView(ov::RemoteContext& context, const ov::Tensor& root,
                         ov::element::Type target) {
  require(root && root.is<ov::RemoteTensor>() &&
              (root.get_element_type() == ov::element::bf16 || root.get_element_type() == ov::element::f16) &&
              (target == ov::element::bf16 || target == ov::element::f16),
          "raw copy requires complete two-byte roots");
  const auto remote = root.as<ov::RemoteTensor>();
  const auto params = remote.get_params();
  require(remote.get_device_name() == context.get_device_name() &&
              params.at("OCL_CONTEXT").as<void*>() == context.get_params().at("OCL_CONTEXT").as<void*>() &&
              params.at(ov::intel_gpu::shared_mem_type.name()).as<ov::intel_gpu::SharedMemType>() ==
                  ov::intel_gpu::SharedMemType::USM_DEVICE_BUFFER,
          "raw source owner differs");
  void* const handle = params.at("MEM_HANDLE").as<void*>();
  require(handle != nullptr, "raw source has no storage");
  auto alias = context.create_tensor(target, root.get_shape(),
      {ov::intel_gpu::shared_mem_type(ov::intel_gpu::SharedMemType::USM_USER_BUFFER),
       {"MEM_HANDLE", handle}});
  require(alias.get_params().at("MEM_HANDLE").as<void*>() == handle &&
              alias.get_shape() == root.get_shape() && alias.get_byte_size() == root.get_byte_size() &&
              alias.get_element_type() == target,
          "raw view did not retain the exact owning allocation");
  return alias;
}

void requireDisjoint(const std::uint16_t* k, const std::uint16_t* v, std::size_t elements) {
  require(k && v && elements > 0U && elements <= std::numeric_limits<std::size_t>::max() / sizeof(*k),
          "empty or oversized host history");
  const auto bytes = elements * sizeof(*k);
  const auto a = reinterpret_cast<std::uintptr_t>(k), b = reinterpret_cast<std::uintptr_t>(v);
  require(bytes <= std::numeric_limits<std::uintptr_t>::max() - a &&
              bytes <= std::numeric_limits<std::uintptr_t>::max() - b &&
              (a + bytes <= b || b + bytes <= a), "host K/V overlap or overflow");
}

} // namespace

class FlashAttentionSession::Impl final {
 public:
  Impl(ov::Core& core, ov::RemoteContext context, const std::filesystem::path& assets,
       std::size_t spatial)
      : spatial_(checkedWindows(spatial)), windows_(2U * spatial_), capacity_(5U * spatial_),
        context_(std::move(context)),
        packedKv_(flashUsesPackedKv(core, context_)),
        kernels_(VerifiedKernelFiles::open(assets, {flashSplitKeyConfig(packedKv_),
            {VerifiedKernelSourceSpec{kFlashSplitKeySource, 2U}, {}}, 1U})),
        attention_(core, context_, makeFlashSplitKeyAttentionModel(capacity_, packedKv_), {},
                   FlashPrecision::rawBf16Transport, kernels_.configPath()),
        finite_(core, context_, makeFlashBf16OutputCheck(kQueryShape), {},
                FlashPrecision::pluginDefault, {}, {"finite"}) {
    const ov::Shape kvShape{capacity_, kWindow, kHeads, kWindow};
    k_ = flashDeviceTensor(context_, ov::element::f16, kvShape);
    v_ = flashDeviceTensor(context_, ov::element::f16, kvShape);
    if (packedKv_) {
      // The scalar subgroup path uses packed K/V; the canonical path retains
      // its native 2D-load layout.
      packing_ = std::make_unique<FlashGpuStage>(core, context_, makePackedKv(capacity_),
          std::vector<FlashStageWeight>{}, FlashPrecision::rawBf16Transport);
      packedK_ = flashDeviceTensor(context_, ov::element::f16, kvShape);
      packedV_ = flashDeviceTensor(context_, ov::element::f16, kvShape);
    }
    q_ = flashDeviceTensor(context_, ov::element::f16, kQueryShape);
    result_ = flashDeviceTensor(context_, ov::element::f16, kQueryShape);
    ids_ = flashDeviceTensor(context_, ov::element::i32, {kHeads, kQueries, 1U, capacity_});
    kSlab_ = flashDeviceTensor(context_, ov::element::bf16, kKvSlab);
    vSlab_ = flashDeviceTensor(context_, ov::element::bf16, kKvSlab);
    const auto slots = ((windows_ + kSlab - 1U) / kSlab) * 2U;
    queries_.reserve(slots);
    for (std::size_t i = 0U; i < slots; ++i)
      queries_.push_back(flashDeviceTensor(context_, ov::element::bf16, kQueryShape));
  }

  void beginLayer(const std::uint16_t* k, const std::uint16_t* v,
                  std::size_t keys, std::size_t elements,
                  bool prevalidated) {
    require(!failed_ && (!begun_ || nextPost_ == windows_), "previous layer is incomplete or failed");
    require(keys <= capacity_ - windows_ && keys % spatial_ == 0U &&
                elements == keys * kWindow * kChannels,
            "history prefix extent differs");
    if (keys == 0U) require(!k && !v, "empty history must have null pointers");
    else {
      requireDisjoint(k, v, elements);
      if (!prevalidated) {
        validateFlashBf16Output(k, elements);
        validateFlashBf16Output(v, elements);
      }
    }
    try {
      if (keys) {
        const ov::Shape shape{keys, kWindow, kHeads, kWindow};
        auto dstK = windowRoi(k_, 0U, keys), dstV = windowRoi(v_, 0U, keys);
        dstK.copy_from(ov::Tensor(ov::element::f16, shape, k));
        dstV.copy_from(ov::Tensor(ov::element::f16, shape, v));
      }
      prefix_ = keys;
      nextPre_ = nextPost_ = 0U;
      pending_ = 0U;
      consumed_ = false;
      begun_ = true;
    } catch (...) { failed_ = true; throw; }
  }

  FlashAttentionPreTargets preTargets(std::size_t start, std::size_t count) {
    require(begun_ && !failed_ && !consumed_ && !pending_ && start == nextPre_,
            "PRE target chronology differs");
    requireSlab(start, count, windows_);
    pending_ = count;
    return {queries_.at(start / kQueries), queries_.at(start / kQueries + 1U), kSlab_, vSlab_};
  }

  void completePre(std::size_t start, std::size_t count) {
    require(begun_ && !failed_ && !consumed_ && count > 0U && pending_ == count && start == nextPre_,
            "PRE completion differs from its pending slab");
    try {
      auto kView = rawView(context_, kSlab_, ov::element::f16);
      auto vView = rawView(context_, vSlab_, ov::element::f16);
      auto srcK = windowRoi(kView, 0U, count), srcV = windowRoi(vView, 0U, count);
      auto dstK = windowRoi(k_, prefix_ + start, count), dstV = windowRoi(v_, prefix_ + start, count);
      srcK.copy_to(dstK);
      srcV.copy_to(dstV);
      nextPre_ += count;
      pending_ = 0U;
    } catch (...) { failed_ = true; throw; }
  }

  void readRetained(std::uint16_t* k, std::uint16_t* v, std::size_t sourceStart,
                    std::size_t count, std::size_t elements) {
    require(begun_ && !failed_ && !pending_ && !consumed_ && nextPre_ == windows_,
            "retained K/V requires complete unconsumed PRE");
    require((sourceStart == 0U || sourceStart == spatial_) && count == windows_ - sourceStart &&
                elements == count * kWindow * kChannels, "retained K/V extent differs");
    requireDisjoint(k, v, elements);
    try {
      const ov::Shape shape{count, kWindow, kHeads, kWindow};
      auto srcK = windowRoi(k_, prefix_ + sourceStart, count);
      auto srcV = windowRoi(v_, prefix_ + sourceStart, count);
      ov::Tensor dstK(ov::element::f16, shape, k), dstV(ov::element::f16, shape, v);
      srcK.copy_to(dstK);
      srcV.copy_to(dstV);
    } catch (...) { failed_ = true; throw; }
  }

  void infer(const std::vector<std::uint8_t>& mask,
             const std::function<void(std::size_t, std::size_t)>& progress) {
    require(begun_ && !failed_ && !pending_ && !consumed_ && nextPre_ == windows_,
            "attention requires complete unconsumed PRE");
    const auto keys = prefix_ + windows_;
    require(mask.size() == kHeads * windows_ * keys &&
                std::all_of(mask.begin(), mask.end(), [](auto bit) { return bit <= 1U; }),
            "mask shape or boolean storage differs");
    // Scan only live keys; the packer adds the fixed device ABI's -1 padding.
    std::vector<std::uint8_t> selected(kHeads * kQueries * keys);
    runBatches([&](std::size_t start, std::size_t count) -> const ov::Tensor& {
      std::fill(selected.begin(), selected.end(), 0U);
      for (std::size_t h = 0U; h < kHeads; ++h) {
        for (std::size_t q = 0U; q < count; ++q)
          std::copy_n(mask.data() + (h * windows_ + start + q) * keys, keys,
                      selected.data() + (h * kQueries + q) * keys);
        // Padded queries are discarded by POST, but cannot select stale K/V.
        for (std::size_t q = count; q < kQueries; ++q)
          selected[(h * kQueries + q) * keys] = 1U;
      }
      packedIds_ = packFlashOrderedIds(selected, kHeads, kQueries, keys, capacity_);
      auto ids = ids_.as<ov::RemoteTensor>();
      ids.copy_from(ov::Tensor(ov::element::i32, ids_.get_shape(), packedIds_.data()));
      return ids_;
    }, progress);
  }

  void inferDirect(const FlashDirectMask& plan,
                   const std::function<void(std::size_t, std::size_t)>& progress) {
    require(begun_ && !failed_ && !pending_ && !consumed_ && nextPre_ == windows_,
            "attention requires complete unconsumed PRE");
    const auto keys = prefix_ + windows_;
    require(plan.heads == kHeads && plan.queryBlocks == windows_ && plan.keyBlocks == keys &&
                plan.spatialRows * plan.spatialCols == spatial_ &&
                plan.groups > 0U && plan.groups * spatial_ == keys && plan.localRange > 0U,
            "direct mask plan differs from active attention geometry");
    const auto slabElements = kHeads * kQueries * capacity_;
    if (packedIds_.size() != slabElements) packedIds_.resize(slabElements);
    const std::vector<ov::Tensor>* cached = lookupOrBuildDirectTables(plan);
    runBatches([&](std::size_t start, std::size_t count) -> const ov::Tensor& {
      if (cached) return cached->at(start / kQueries);
      fillFlashDirectOrderedIds(plan, start, count, kQueries, capacity_, packedIds_.data());
      auto ids = ids_.as<ov::RemoteTensor>();
      ids.copy_from(ov::Tensor(ov::element::i32, ids_.get_shape(), packedIds_.data()));
      return ids_;
    }, progress);
  }

  std::pair<ov::Tensor, ov::Tensor> postTargets(std::size_t start, std::size_t count) {
    require(begun_ && !failed_ && consumed_ && start == nextPost_, "POST target chronology differs");
    requireSlab(start, count, windows_);
    auto result = std::make_pair(queries_.at(start / kQueries), queries_.at(start / kQueries + 1U));
    nextPost_ += count;
    return result;
  }

 private:
  struct DirectTableKey final {
    std::size_t spatialRows = 0U;
    std::size_t spatialCols = 0U;
    std::size_t groups = 0U;
    std::size_t localRange = 0U;
    std::size_t queryBlocks = 0U;
    bool operator==(const DirectTableKey& other) const noexcept {
      return spatialRows == other.spatialRows && spatialCols == other.spatialCols &&
             groups == other.groups && localRange == other.localRange &&
             queryBlocks == other.queryBlocks;
    }
  };

  const std::vector<ov::Tensor>* lookupOrBuildDirectTables(const FlashDirectMask& plan) {
    const DirectTableKey key{plan.spatialRows, plan.spatialCols, plan.groups,
                             plan.localRange, plan.queryBlocks};
    for (auto it = directTables_.begin(); it != directTables_.end(); ++it) {
      if (!(it->first == key)) continue;
      auto entry = std::move(*it);
      directTables_.erase(it);
      directTables_.push_back(std::move(entry));
      return &directTables_.back().second;
    }
    try {
      const auto batches = (windows_ + kQueries - 1U) / kQueries;
      std::vector<ov::Tensor> table;
      table.reserve(batches);
      for (std::size_t start = 0U; start < windows_; start += kQueries) {
        const auto count = std::min(kQueries, windows_ - start);
        fillFlashDirectOrderedIds(plan, start, count, kQueries, capacity_, packedIds_.data());
        auto device = flashDeviceTensor(context_, ov::element::i32, ids_.get_shape());
        device.as<ov::RemoteTensor>().copy_from(
            ov::Tensor(ov::element::i32, ids_.get_shape(), packedIds_.data()));
        table.push_back(std::move(device));
      }
      if (directTables_.size() >= 2U) directTables_.erase(directTables_.begin());
      directTables_.emplace_back(key, std::move(table));
      return &directTables_.back().second;
    } catch (const std::exception&) {
      // Fall back cleanly to the single reusable ids_ buffer under VRAM pressure.
      directTables_.clear();
      return nullptr;
    }
  }

  template <class BatchIds>
  void runBatches(BatchIds&& batchIds,
                  const std::function<void(std::size_t, std::size_t)>& progress) {
    try {
      if (packing_)
        packing_->run({{"K", k_}, {"V", v_}}, {{"Kpacked", packedK_}, {"Vpacked", packedV_}});
      const auto batches = (windows_ + kQueries - 1U) / kQueries;
      if (progress) progress(0U, batches);
      for (std::size_t start = 0U; start < windows_; start += kQueries) {
        const auto count = std::min(kQueries, windows_ - start);
        const auto& ids = batchIds(start, count);
        auto qView = rawView(context_, queries_.at(start / kQueries), ov::element::f16);
        qView.copy_to(q_);
        attention_.run({{"Q", q_}, {"K", packedKv_ ? packedK_ : k_},
                        {"V", packedKv_ ? packedV_ : v_}, {"blocks", ids}}, {{"attention", result_}});
        auto resultView = rawView(context_, result_, ov::element::bf16);
        auto& destination = queries_.at(start / kQueries);
        resultView.copy_to(destination);
        finite_.run({{"data", destination}}, {});
        if (progress) progress(start / kQueries + 1U, batches);
      }
      consumed_ = true;
    } catch (...) {
      directTables_.clear();
      failed_ = true;
      throw;
    }
  }

  std::size_t spatial_, windows_, capacity_;
  ov::RemoteContext context_;
  bool packedKv_;
  VerifiedKernelFiles kernels_;
  FlashGpuStage attention_, finite_;
  std::unique_ptr<FlashGpuStage> packing_;
  ov::Tensor k_, v_, packedK_, packedV_, q_, result_, ids_, kSlab_, vSlab_;
  std::vector<ov::Tensor> queries_;
  std::vector<std::int32_t> packedIds_;
  std::vector<std::pair<DirectTableKey, std::vector<ov::Tensor>>> directTables_;
  std::size_t prefix_ = 0U, nextPre_ = 0U, nextPost_ = 0U, pending_ = 0U;
  bool begun_ = false, consumed_ = false, failed_ = false;
};

FlashAttentionSession::FlashAttentionSession(ov::Core& core, ov::RemoteContext context,
    const std::filesystem::path& assets, std::size_t spatialWindows)
    : impl_(std::make_unique<Impl>(core, std::move(context), assets, spatialWindows)) {}
FlashAttentionSession::~FlashAttentionSession() = default;
FlashAttentionSession::FlashAttentionSession(FlashAttentionSession&&) noexcept = default;
FlashAttentionSession& FlashAttentionSession::operator=(FlashAttentionSession&&) noexcept = default;
void FlashAttentionSession::beginLayer(const std::uint16_t* k, const std::uint16_t* v,
    std::size_t keys, std::size_t elements, bool prevalidated) {
  impl_->beginLayer(k, v, keys, elements, prevalidated);
}
FlashAttentionPreTargets FlashAttentionSession::preTargets(std::size_t start, std::size_t count) {
  return impl_->preTargets(start, count);
}
void FlashAttentionSession::completePre(std::size_t start, std::size_t count) { impl_->completePre(start, count); }
void FlashAttentionSession::readRetained(std::uint16_t* k, std::uint16_t* v,
    std::size_t start, std::size_t count, std::size_t elements) { impl_->readRetained(k, v, start, count, elements); }
void FlashAttentionSession::infer(const std::vector<std::uint8_t>& mask,
    const std::function<void(std::size_t, std::size_t)>& progress) { impl_->infer(mask, progress); }
void FlashAttentionSession::inferDirect(const FlashDirectMask& plan,
    const std::function<void(std::size_t, std::size_t)>& progress) { impl_->inferDirect(plan, progress); }
std::pair<ov::Tensor, ov::Tensor> FlashAttentionSession::postTargets(std::size_t start, std::size_t count) {
  return impl_->postTargets(start, count);
}

} // namespace otc::upscale
