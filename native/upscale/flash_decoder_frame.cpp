#include "flash_decoder_frame.hpp"
#include "parallel_for.hpp"

#include "model_prepare_detail.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <limits>
#include <stdexcept>

namespace otc::upscale {
namespace {

constexpr std::size_t kMiddleRows = kFlashDecoderFrameWorkingHeight / 2;
constexpr std::size_t kMiddleCoreRows = kMiddleRows / kFlashDecoderFrameLanes;
constexpr std::size_t kMiddleHaloRows = 12;
constexpr std::size_t kTileMiddleRows = kMiddleCoreRows + 2 * kMiddleHaloRows;

void require(bool condition, const char* message) {
  if (!condition) throw std::invalid_argument(message);
}

std::array<FlashDecoderFrameTile, kFlashDecoderFrameLanes> makeTiles() {
  std::array<FlashDecoderFrameTile, kFlashDecoderFrameLanes> result{};
  for (std::size_t lane = 0; lane < result.size(); ++lane) {
    const auto global_middle_start = lane * kMiddleCoreRows;
    const auto input_middle_start = std::min(
        std::max<std::size_t>(global_middle_start, kMiddleHaloRows) -
            kMiddleHaloRows,
        kMiddleRows - kTileMiddleRows);
    const auto local_middle_start = global_middle_start - input_middle_start;
    result[lane] = {
        input_middle_start / 2,
        kFlashDecoderFrameTileCompactRows,
        2 * local_middle_start,
        2 * global_middle_start,
        kFlashDecoderFrameTileCoreRows,
    };
  }
  return result;
}

const std::array<FlashDecoderFrameTile, kFlashDecoderFrameLanes>& tiles() {
  static const auto value = makeTiles();
  return value;
}

bool validRawBf16(std::uint16_t bits) {
  // 0x7f00 is the first BF16 magnitude whose doubled F32 value overflows;
  // it is therefore rejected along with Inf/NaN, matching plus_decoder.py.
  return (bits & 0x7fffU) < 0x7f00U;
}

float bitsToFloat(std::uint32_t bits) {
  float value = 0.0f;
  std::memcpy(&value, &bits, sizeof(value));
  return value;
}

std::uint16_t roundBf16(float value) {
  std::uint32_t bits = 0;
  std::memcpy(&bits, &value, sizeof(bits));
  std::uint8_t bytes[sizeof(bits)] = {
      static_cast<std::uint8_t>(bits), static_cast<std::uint8_t>(bits >> 8),
      static_cast<std::uint8_t>(bits >> 16), static_cast<std::uint8_t>(bits >> 24),
  };
  // Reuse the authenticated native RNE implementation; this is not a numeric
  // FP16 conversion.
  prepare_detail::f32ToBf16Rne(bytes, sizeof(bytes));
  return static_cast<std::uint16_t>(bytes[0] | (std::uint16_t(bytes[1]) << 8));
}

float normalizeWord(std::uint16_t bits) {
  require(validRawBf16(bits), "decoder tile contains non-finite or overflowing BF16");
  const float source = bitsToFloat(static_cast<std::uint32_t>(bits) << 16);
  // Preserve both source operations, without a compiler FMA changing rounding.
  volatile float doubled = source * 2.0f;
  volatile float shifted = doubled - 1.0f;
  const float result = bitsToFloat(static_cast<std::uint32_t>(roundBf16(shifted)) << 16);
  require(std::isfinite(result), "decoder normalization produced non-finite F32");
  return result;
}

const std::array<std::uint16_t, 256>& rgbLut() {
  static const auto value = [] {
    std::array<std::uint16_t, 256> result{};
    for (std::size_t color = 0; color < result.size(); ++color) {
      // Match source F32 division/subtraction, not reciprocal multiplication.
      volatile float divided = static_cast<float>(color) / 127.5f;
      volatile float shifted = divided - 1.0f;
      result[color] = roundBf16(shifted);
    }
    return result;
  }();
  return value;
}

void requireDisjoint(const void* input, std::size_t input_bytes,
                     const void* output, std::size_t output_bytes) {
  const auto first = reinterpret_cast<std::uintptr_t>(input);
  const auto second = reinterpret_cast<std::uintptr_t>(output);
  constexpr auto maximum = std::numeric_limits<std::uintptr_t>::max();
  require(first <= maximum - input_bytes && second <= maximum - output_bytes,
          "decoder packing address extent overflows");
  require(first + input_bytes <= second || second + output_bytes <= first,
          "decoder packed output overlaps an input");
}

const std::array<float, 1U << 16>& normalizationLut() {
  static const auto value = [] {
    std::array<float, 1U << 16> result{};
    result.fill(std::numeric_limits<float>::quiet_NaN());
    for (std::size_t bits = 0; bits < result.size(); ++bits) {
      const auto word = static_cast<std::uint16_t>(bits);
      if (validRawBf16(word)) result[bits] = normalizeWord(word);
    }
    return result;
  }();
  return value;
}

std::uint8_t publish8(float value) {
  require(std::isfinite(value), "decoder normalization produced non-finite F32");
  const float clipped = std::clamp(value, -1.0F, 1.0F);
  // Preserve the original F32 scaling, then round the bounded nonnegative
  // value without a libm call for each UHD channel.
  return static_cast<std::uint8_t>(static_cast<double>((clipped + 1.0F) * 127.5F) + 0.5);
}

const std::array<std::uint8_t, 1U << 16>& rgb8NormalizationLut() {
  static const auto value = [] {
    std::array<std::uint8_t, 1U << 16> result{};
    const auto& normal = normalizationLut();
    for (std::size_t bits = 0; bits < result.size(); ++bits) {
      if (validRawBf16(static_cast<std::uint16_t>(bits)))
        result[bits] = publish8(normal[bits]);
    }
    return result;
  }();
  return value;
}

const FlashDecoderFrameTile& validateTileScatter(const std::uint16_t* raw_bf16,
                                                 std::size_t raw_elements,
                                                 const FlashDecoderFrameTile& tile,
                                                 std::size_t working_height,
                                                 std::size_t working_width,
                                                 std::size_t compact_rows,
                                                 std::size_t tile_raw_rows,
                                                 std::size_t visible_height,
                                                 std::size_t visible_width,
                                                 const void* destination,
                                                 std::size_t destination_elements,
                                                 std::size_t element_bytes) {
  require(visible_height > 0 && visible_height <= working_height &&
              visible_width > 0 && visible_width <= working_width,
          "decoder visible crop exceeds the working raster");
  const auto expectedRaw = kFlashDecoderFrameChannels * tile_raw_rows * working_width;
  require(raw_elements == expectedRaw, "decoder raw tile element count differs");
  // Canonical geometry bounds this product at 25,067,520 elements.
  const auto expectedDestination = kFlashDecoderFrameChannels * visible_height * visible_width;
  require(destination_elements == expectedDestination,
          "decoder destination element count differs");
  require(raw_bf16 != nullptr && destination != nullptr,
          "decoder tile and destination pointers are required");
  requireDisjoint(raw_bf16, raw_elements * sizeof(*raw_bf16),
                  destination, destination_elements * element_bytes);
  require(tile.compact_row_start + tile.compact_row_count <= compact_rows,
          "decoder compact tile exceeds its parent");
  require(tile.local_frame_output_start + tile.core_rows <= tile_raw_rows &&
              tile.global_frame_start + tile.core_rows <= working_height,
          "decoder tile core exceeds its raw or global raster");

  // Validate the entire raw result, including halo/discarded rows, before
  // touching the caller's frame, so a nonfinite tile cannot partly update it.
  for (std::size_t index = 0; index < raw_elements; ++index)
    require(validRawBf16(raw_bf16[index]),
            "decoder tile contains non-finite or overflowing BF16");
  return tile;
}

void scatterPlanar(const std::uint16_t* raw_bf16, const FlashDecoderFrameTile& tile,
                   std::size_t working_width, std::size_t tile_raw_rows,
                   std::size_t visible_height, std::size_t visible_width,
                   float* destination) {
  const auto& lut = normalizationLut();
  const auto targetStop = std::min(tile.global_frame_start + tile.core_rows, visible_height);
  if (targetStop <= tile.global_frame_start) return;
  const auto plane = visible_height * visible_width;
  for (std::size_t channel = 0; channel < kFlashDecoderFrameChannels; ++channel) {
    const auto rawChannel = channel * tile_raw_rows * working_width;
    const auto destinationChannel = channel * plane;
    for (std::size_t globalRow = tile.global_frame_start; globalRow < targetStop; ++globalRow) {
      const auto localRow = tile.local_frame_output_start + (globalRow - tile.global_frame_start);
      const auto rawRow = rawChannel + localRow * working_width;
      const auto destinationRow = destinationChannel + globalRow * visible_width;
      for (std::size_t column = 0; column < visible_width; ++column)
        destination[destinationRow + column] = lut[raw_bf16[rawRow + column]];
    }
  }
}

void scatterRgb8(const std::uint16_t* raw_bf16, const FlashDecoderFrameTile& tile,
                 std::size_t working_width, std::size_t tile_raw_rows,
                 std::size_t visible_height, std::size_t visible_width,
                 std::uint8_t* destination) {
  const auto& lut = rgb8NormalizationLut();
  const auto targetStop = std::min(tile.global_frame_start + tile.core_rows, visible_height);
  if (targetStop <= tile.global_frame_start) return;
  const auto rawPlane = tile_raw_rows * working_width;
  for (std::size_t globalRow = tile.global_frame_start; globalRow < targetStop; ++globalRow) {
    const auto localRow = tile.local_frame_output_start + (globalRow - tile.global_frame_start);
    const auto* rawR = raw_bf16 + localRow * working_width;
    const auto* rawG = rawR + rawPlane;
    const auto* rawB = rawG + rawPlane;
    auto* dst = destination + globalRow * visible_width * kFlashDecoderFrameChannels;
    for (std::size_t column = 0; column < visible_width; ++column) {
      dst[column * 3U] = lut[rawR[column]];
      dst[column * 3U + 1U] = lut[rawG[column]];
      dst[column * 3U + 2U] = lut[rawB[column]];
    }
  }
}

void requireCanonicalPlan(const FlashDecoderPlan& plan) {
  const auto expected = makeFlashDecoderPlan(plan.geometry);
  require(plan.compactRows == expected.compactRows &&
              plan.compactWidth == expected.compactWidth &&
              plan.lanes == expected.lanes &&
              plan.tileCompactRows == expected.tileCompactRows &&
              plan.tileGrowthRows == expected.tileGrowthRows &&
              plan.tileRawRows == expected.tileRawRows &&
              plan.rawTileElements == expected.rawTileElements &&
              plan.frontHistoryBytes == expected.frontHistoryBytes &&
              plan.tileHistoryBytes == expected.tileHistoryBytes &&
              plan.swappedTileRootCount == expected.swappedTileRootCount &&
              plan.hostRootBytes == expected.hostRootBytes &&
              plan.deviceRootBytes == expected.deviceRootBytes &&
              plan.tiles == expected.tiles,
          "decoder plan is not canonical");
}

}  // namespace

const FlashDecoderFrameTile& FlashDecoderPlan::tile(std::size_t lane) const {
  if (lane >= tiles.size())
    throw std::out_of_range("decoder frame lane is outside the plan");
  return tiles[lane];
}

FlashDecoderPlan makeFlashDecoderPlan(const FlashGeometry& geometry) {
  const auto g = makeFlashGeometry(geometry.visibleHeight, geometry.visibleWidth);
  require(geometry.workingHeight == g.workingHeight &&
              geometry.workingWidth == g.workingWidth &&
              geometry.tokenHeight == g.tokenHeight &&
              geometry.tokenWidth == g.tokenWidth &&
              geometry.latentHeight == g.latentHeight &&
              geometry.latentWidth == g.latentWidth &&
              geometry.spatialTokens == g.spatialTokens &&
              geometry.spatialWindows == g.spatialWindows,
          "decoder geometry is not canonical");
  FlashDecoderPlan plan;
  plan.geometry = g;
  plan.compactRows = g.workingHeight / 4U;
  plan.compactWidth = g.workingWidth / 4U;
  plan.lanes = (plan.compactRows + 33U) / 34U;
  plan.tileCompactRows = std::min(plan.compactRows,
                                  (plan.compactRows + plan.lanes - 1U) / plan.lanes + 12U);
  plan.tileGrowthRows = 2U * plan.tileCompactRows;
  plan.tileRawRows = 4U * plan.tileCompactRows;
  plan.rawTileElements = kFlashDecoderFrameChannels * plan.tileRawRows * g.workingWidth;
  plan.tiles.reserve(plan.lanes);
  for (std::size_t lane = 0U; lane < plan.lanes; ++lane) {
    const auto a = (lane * plan.compactRows) / plan.lanes;
    const auto b = ((lane + 1U) * plan.compactRows) / plan.lanes;
    const auto s = std::min(a > 6U ? a - 6U : 0U, plan.compactRows - plan.tileCompactRows);
    plan.tiles.push_back({s, plan.tileCompactRows, 4U * (a - s), 4U * a, 4U * (b - a)});
  }
  const auto h8 = static_cast<std::uint64_t>(g.workingHeight / 8U);
  const auto w8 = static_cast<std::uint64_t>(g.workingWidth / 8U);
  const auto h4 = static_cast<std::uint64_t>(plan.compactRows);
  const auto w4 = static_cast<std::uint64_t>(plan.compactWidth);
  const auto w2 = static_cast<std::uint64_t>(g.workingWidth / 2U);
  const auto w = static_cast<std::uint64_t>(g.workingWidth);
  plan.frontHistoryBytes = 3ULL * (512ULL * h8 * w8 + 256ULL * h4 * w4) * 2ULL;
  plan.tileHistoryBytes = 128ULL * static_cast<std::uint64_t>(plan.tileGrowthRows) * w2 * 2ULL;
  plan.swappedTileRootCount = 3ULL * static_cast<std::uint64_t>(plan.lanes) + 3ULL;
  plan.hostRootBytes = 3ULL * plan.frontHistoryBytes + 256ULL * h4 * w4 * 2ULL;
  plan.deviceRootBytes =
      256ULL * static_cast<std::uint64_t>(plan.tileCompactRows) * w4 * 2ULL +
      (plan.swappedTileRootCount + 4ULL) * plan.tileHistoryBytes +
      3ULL * static_cast<std::uint64_t>(plan.tileRawRows) * w * 2ULL +
      2ULL * (256ULL * 256ULL + 128ULL * 128ULL) * 2ULL;
  return plan;
}

const FlashDecoderFrameTile& flashDecoderFrameTile(std::size_t lane) {
  if (lane >= kFlashDecoderFrameLanes)
    throw std::out_of_range("decoder frame lane is outside the fixed 16-lane ABI");
  return tiles()[lane];
}

void packFlashLqRgb(const std::array<const std::uint8_t*, 4>& rgb,
                    std::size_t frame_count, std::size_t rgb_frame_bytes,
                    const FlashGeometry& geometry, std::uint16_t* packed,
                    std::size_t packed_elements) {
  const auto canonical = makeFlashGeometry(geometry.visibleHeight, geometry.visibleWidth);
  require(geometry.workingHeight == canonical.workingHeight &&
              geometry.workingWidth == canonical.workingWidth,
          "LQ packing geometry is not canonical");
  // Canonical geometry bounds these products on a supported size_t.
  require(frame_count == 1U || frame_count == 4U, "LQ packing requires one or four frames");
  const auto plane = canonical.workingHeight * canonical.workingWidth;
  require(rgb_frame_bytes == 3U * canonical.visibleHeight * canonical.visibleWidth &&
              packed_elements == 3U * frame_count * plane && packed,
          "LQ packing buffer extent differs");
  for (std::size_t frame = 0; frame < frame_count; ++frame) {
    require(rgb[frame], "LQ RGB frame is null");
    requireDisjoint(rgb[frame], rgb_frame_bytes, packed, packed_elements * sizeof(*packed));
  }
  const auto& lut = rgbLut();
  const auto packPlane = [&](std::size_t task) {
    const std::size_t channel = task / frame_count;
    const std::size_t frame = task % frame_count;
    for (std::size_t y = 0; y < canonical.workingHeight; ++y) {
      const auto row = std::min(y, canonical.visibleHeight - 1U);
      const auto* source = rgb[frame] + row * canonical.visibleWidth * 3U;
      auto* target = packed + (channel * frame_count + frame) * plane + y * canonical.workingWidth;
      for (std::size_t x = 0; x < canonical.workingWidth; ++x)
        target[x] = lut[source[3U * std::min(x, canonical.visibleWidth - 1U) + channel]];
    }
  };
  const std::size_t taskCount = 3U * frame_count;
  if (plane >= 262'144U && taskCount >= 3U) sharedCpuPool().parallelFor(taskCount, packPlane);
  else for (std::size_t task = 0U; task < taskCount; ++task) packPlane(task);
}

void packFlashDecoderParentRgb(const std::array<const std::uint8_t*, 4>& rgb,
                               std::size_t rgb_frame_bytes,
                               const FlashGeometry& geometry,
                               const std::uint16_t* latent_chunk,
                               std::size_t latent_elements,
                               std::size_t inner,
                               std::uint16_t* packed,
                               std::size_t packed_elements) {
  const auto canonical = makeFlashGeometry(geometry.visibleHeight, geometry.visibleWidth);
  require(geometry.workingHeight == canonical.workingHeight &&
              geometry.workingWidth == canonical.workingWidth &&
              geometry.latentHeight == canonical.latentHeight &&
              geometry.latentWidth == canonical.latentWidth &&
              geometry.tokenHeight == canonical.tokenHeight &&
              geometry.tokenWidth == canonical.tokenWidth &&
              geometry.spatialTokens == canonical.spatialTokens &&
              geometry.spatialWindows == canonical.spatialWindows,
          "decoder packing geometry is not canonical");
  // Canonical geometry bounds all products, including on a 32-bit size_t.
  const auto plane = canonical.latentHeight * canonical.latentWidth;
  require(rgb_frame_bytes == 3 * canonical.visibleHeight * canonical.visibleWidth &&
              latent_elements == 16 * 4 * plane && packed_elements == 784 * plane,
          "decoder packing buffer extent differs");
  require(inner < 4 && packed && latent_chunk, "decoder packing inputs are invalid");
  for (const auto* frame : rgb) {
    require(frame, "decoder RGB frame is null");
    requireDisjoint(frame, rgb_frame_bytes, packed, packed_elements * sizeof(*packed));
  }
  requireDisjoint(latent_chunk, latent_elements * sizeof(*latent_chunk),
                  packed, packed_elements * sizeof(*packed));
  for (std::size_t index = 0; index < latent_elements; ++index)
    require((latent_chunk[index] & 0x7f80U) != 0x7f80U,
            "decoder latent chunk contains non-finite BF16");

  const auto& lut = rgbLut();
  const auto packPlane = [&](std::size_t task) {
    const std::size_t channel = task / rgb.size();
    const std::size_t frame = task % rgb.size();
    for (std::size_t dy = 0; dy < 8; ++dy)
      for (std::size_t dx = 0; dx < 8; ++dx) {
        const auto packed_channel = ((channel * 4 + frame) * 8 + dy) * 8 + dx;
        auto* target = packed + packed_channel * plane;
        for (std::size_t y = 0; y < canonical.latentHeight; ++y) {
          const auto row = std::min(8 * y + dy, canonical.visibleHeight - 1);
          const auto* source = rgb[frame] + row * canonical.visibleWidth * 3;
          for (std::size_t x = 0; x < canonical.latentWidth; ++x) {
            const auto column = std::min(8 * x + dx, canonical.visibleWidth - 1);
            target[y * canonical.latentWidth + x] = lut[source[3 * column + channel]];
          }
        }
      }
  };
  const std::size_t taskCount = 3U * rgb.size();
  if (plane >= 16'384U) sharedCpuPool().parallelFor(taskCount, packPlane);
  else for (std::size_t task = 0U; task < taskCount; ++task) packPlane(task);
  for (std::size_t channel = 0; channel < 16; ++channel)
    std::copy_n(latent_chunk + (channel * 4 + inner) * plane, plane,
                packed + (768 + channel) * plane);
}

void normalizeAndScatterFlashDecoderTile(const std::uint16_t* raw_bf16,
                                          std::size_t raw_elements,
                                          std::size_t lane,
                                          std::size_t visible_height,
                                          std::size_t visible_width,
                                          float* destination,
                                          std::size_t destination_elements) {
  const auto& tile = validateTileScatter(
      raw_bf16, raw_elements, flashDecoderFrameTile(lane),
      kFlashDecoderFrameWorkingHeight, kFlashDecoderFrameWorkingWidth,
      kFlashDecoderFrameCompactRows, kFlashDecoderFrameTileRows,
      visible_height, visible_width, destination, destination_elements,
      sizeof(*destination));
  scatterPlanar(raw_bf16, tile, kFlashDecoderFrameWorkingWidth,
                kFlashDecoderFrameTileRows, visible_height, visible_width, destination);
}

void normalizeAndScatterFlashDecoderTileRgb8(const std::uint16_t* raw_bf16,
                                              std::size_t raw_elements,
                                              std::size_t lane,
                                              std::size_t visible_height,
                                              std::size_t visible_width,
                                              std::uint8_t* destination,
                                              std::size_t destination_elements) {
  const auto& tile = validateTileScatter(
      raw_bf16, raw_elements, flashDecoderFrameTile(lane),
      kFlashDecoderFrameWorkingHeight, kFlashDecoderFrameWorkingWidth,
      kFlashDecoderFrameCompactRows, kFlashDecoderFrameTileRows,
      visible_height, visible_width, destination, destination_elements,
      sizeof(*destination));
  scatterRgb8(raw_bf16, tile, kFlashDecoderFrameWorkingWidth,
              kFlashDecoderFrameTileRows, visible_height, visible_width, destination);
}

void normalizeAndScatterFlashDecoderTileVerified(const std::uint16_t* raw_bf16,
                                                  std::size_t raw_elements,
                                                  const FlashDecoderPlan& plan,
                                                  std::size_t lane,
                                                  float* destination,
                                                  std::size_t destination_elements) {
  const auto& tile = validateTileScatter(
      raw_bf16, raw_elements, plan.tile(lane),
      plan.geometry.workingHeight, plan.geometry.workingWidth,
      plan.compactRows, plan.tileRawRows,
      plan.geometry.visibleHeight, plan.geometry.visibleWidth,
      destination, destination_elements, sizeof(*destination));
  scatterPlanar(raw_bf16, tile, plan.geometry.workingWidth, plan.tileRawRows,
                plan.geometry.visibleHeight, plan.geometry.visibleWidth, destination);
}

void normalizeAndScatterFlashDecoderTileRgb8Verified(const std::uint16_t* raw_bf16,
                                                      std::size_t raw_elements,
                                                      const FlashDecoderPlan& plan,
                                                      std::size_t lane,
                                                      std::uint8_t* destination,
                                                      std::size_t destination_elements) {
  const auto& tile = validateTileScatter(
      raw_bf16, raw_elements, plan.tile(lane),
      plan.geometry.workingHeight, plan.geometry.workingWidth,
      plan.compactRows, plan.tileRawRows,
      plan.geometry.visibleHeight, plan.geometry.visibleWidth,
      destination, destination_elements, sizeof(*destination));
  scatterRgb8(raw_bf16, tile, plan.geometry.workingWidth, plan.tileRawRows,
              plan.geometry.visibleHeight, plan.geometry.visibleWidth, destination);
}

void normalizeAndScatterFlashDecoderTile(const std::uint16_t* raw_bf16,
                                          std::size_t raw_elements,
                                          const FlashDecoderPlan& plan,
                                          std::size_t lane,
                                          float* destination,
                                          std::size_t destination_elements) {
  requireCanonicalPlan(plan);
  normalizeAndScatterFlashDecoderTileVerified(
      raw_bf16, raw_elements, plan, lane, destination, destination_elements);
}

void normalizeAndScatterFlashDecoderTileRgb8(const std::uint16_t* raw_bf16,
                                              std::size_t raw_elements,
                                              const FlashDecoderPlan& plan,
                                              std::size_t lane,
                                              std::uint8_t* destination,
                                              std::size_t destination_elements) {
  requireCanonicalPlan(plan);
  normalizeAndScatterFlashDecoderTileRgb8Verified(
      raw_bf16, raw_elements, plan, lane, destination, destination_elements);
}

}  // namespace otc::upscale
