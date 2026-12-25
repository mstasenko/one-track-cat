#include <cassert>
#include <fstream>
#include <unistd.h>
#include <chrono>
#include <filesystem>
#include <iostream>
#include <sstream>
#include <string>
#include <utility>
#include <vector>
#include <openvino/opsets/opset13.hpp>

#define main workerMain
#include "main.cpp"
#undef main

namespace {

std::vector<char*> rawArguments(std::vector<std::string>& arguments) {
  std::vector<char*> raw;
  raw.reserve(arguments.size());
  for (auto& argument : arguments) raw.push_back(argument.data());
  return raw;
}

bool rejects(std::vector<std::string> arguments) {
  auto raw = rawArguments(arguments);
  try {
    (void)otc::upscale::parseOptions(static_cast<int>(raw.size()), raw.data());
  } catch (const std::runtime_error&) {
    return true;
  }
  return false;
}

struct RunResult final {
  int exit = 0;
  std::string output;
  std::string errors;
};

RunResult runPassthrough(const std::string& input, const char* outputFps = "3", const char* inputFps = "3") {
  std::vector<std::string> arguments{
      "otc-upscale", "--mode", "base", "--width", "2", "--height", "1",
      "--fps", inputFps, "--output-width", "2", "--output-height", "1",
      "--output-fps", outputFps, "--duration", "1", "--device", "CPU"};
  auto raw = rawArguments(arguments);
  std::istringstream inputStream(input);
  std::ostringstream outputStream;
  std::ostringstream errorStream;
  auto* oldInput = std::cin.rdbuf(inputStream.rdbuf());
  auto* oldOutput = std::cout.rdbuf(outputStream.rdbuf());
  auto* oldError = std::cerr.rdbuf(errorStream.rdbuf());
  std::cin.clear();
  std::cout.clear();
  std::cerr.clear();
  otc::upscale::stopRequested = 0;
  const int exit = workerMain(static_cast<int>(raw.size()), raw.data());
  std::cin.rdbuf(oldInput);
  std::cout.rdbuf(oldOutput);
  std::cerr.rdbuf(oldError);
  std::cin.clear();
  std::cout.clear();
  std::cerr.clear();
  return {exit, outputStream.str(), errorStream.str()};
}

std::vector<std::string> validArguments() {
  return {"worker", "--mode", "turbo", "--width", "2", "--height", "1",
          "--fps", "3", "--output-width", "2", "--output-height", "1",
          "--output-fps", "3", "--duration", "1", "--device", "CPU"};
}

void checkRgbRotation() {
  const otc::upscale::RgbFrame source{
      2, 3,
      {1U, 2U, 3U, 4U, 5U, 6U,
       7U, 8U, 9U, 10U, 11U, 12U,
       13U, 14U, 15U, 16U, 17U, 18U}};
  const auto clockwise = otc::upscale::rotateRgb90(source, otc::upscale::Rotation90::clockwise);
  assert(clockwise.width == 3 && clockwise.height == 2);
  assert((clockwise.pixels == std::vector<std::uint8_t>{
              13U, 14U, 15U, 7U, 8U, 9U, 1U, 2U, 3U,
              16U, 17U, 18U, 10U, 11U, 12U, 4U, 5U, 6U}));
  const auto restored =
      otc::upscale::rotateRgb90(clockwise, otc::upscale::Rotation90::counterClockwise);
  assert(restored.width == source.width && restored.height == source.height);
  assert(restored.pixels == source.pixels);

  bool rejected = false;
  try {
    (void)otc::upscale::rotateRgb90(otc::upscale::RgbFrame{0, 2, {}},
                                otc::upscale::Rotation90::clockwise);
  } catch (const std::runtime_error&) {
    rejected = true;
  }
  assert(rejected);
  rejected = false;
  try {
    (void)otc::upscale::rotateRgb90(otc::upscale::RgbFrame{2, 2, {1U, 2U, 3U}},
                                otc::upscale::Rotation90::clockwise);
  } catch (const std::runtime_error&) {
    rejected = true;
  }
  assert(rejected);
}

void checkRgbRounding() {
  using otc::upscale::floatToByte;
  const auto matchesReference = [](float value) {
    const auto expected = static_cast<std::uint8_t>(
        std::clamp(std::lround(static_cast<double>(value) * 255.0), 0L, 255L));
    assert(floatToByte(value) == expected);
  };
  for (int color = 0; color < 255; ++color) {
    const auto midpoint = static_cast<float>((color + 0.5) / 255.0);
    matchesReference(midpoint);
    matchesReference(std::nextafter(midpoint, 0.0F));
    matchesReference(std::nextafter(midpoint, 1.0F));
  }
  for (unsigned bits = 0; bits < 65536; ++bits) {
    if ((bits & 0x7f80U) == 0x7f80U) continue;
    const std::uint32_t f32bits = bits << 16U;
    float value;
    std::memcpy(&value, &f32bits, sizeof(value));
    // Normalized Flash output has only BF16 values. Check its conversion too.
    const auto scaled = (std::clamp(value, -1.0F, 1.0F) + 1.0F) * 127.5F;
    assert(static_cast<std::uint8_t>(static_cast<double>(scaled) + 0.5) ==
           static_cast<std::uint8_t>(std::lround(scaled)));
    if (value >= -1.0F && value <= 2.0F) matchesReference(value);
  }
  assert(floatToByte(std::numeric_limits<float>::max()) == 255);
  assert(floatToByte(-std::numeric_limits<float>::max()) == 0);
  for (float value : {std::numeric_limits<float>::infinity(),
                      -std::numeric_limits<float>::infinity(),
                      std::numeric_limits<float>::quiet_NaN()}) {
    bool rejected = false;
    try { (void)floatToByte(value); } catch (const std::runtime_error&) { rejected = true; }
    assert(rejected);
  }
}

void checkAlignedInterpolationClock() {
  using namespace otc::upscale;
  Options sourceOptions{};
  sourceOptions.fps = 30.000845094228005;
  sourceOptions.outputFps = 60;
  sourceOptions.duration = 17.30411991549296;
  auto clock = sourceOptions;
  clock.fps = alignedInterpolationFps(sourceOptions.fps, sourceOptions.outputFps, sourceOptions.duration);
  const auto count = outputFrameCount(sourceOptions.duration, sourceOptions.fps);
  std::uint64_t next = 0;
  InterpolationWindow window{clock.fps, [&](const SourceFrame*) -> std::optional<SourceFrame> {
    if (next >= count) return std::nullopt;
    return SourceFrame{next++, RgbFrame{1, 1, {1, 2, 3}}, false};
  }, {}, {}, false};
  assert(window.initialize());
  const auto outputCount = outputFrameCount(sourceOptions.duration, sourceOptions.outputFps);
  std::size_t interpolated = 0;
  for (std::uint64_t index = 0; index < outputCount; ++index) {
    const double time = static_cast<double>(index) / sourceOptions.outputFps;
    window.ensureRight(time);
    assert(window.left);
    if (!window.right) continue;
    const double alpha = (time * clock.fps - window.left->index) /
        static_cast<double>(window.right->index - window.left->index);
    if (alpha > kTimeEpsilon && alpha < 1.0 - kTimeEpsilon) ++interpolated;
    else {
      // Every second output is an existing source frame, not an AI remake.
      assert(index % 2 == 0);
      const auto copied = alpha < 0.5 ? window.left->index : window.right->index;
      assert(copied == index / 2);
    }
  }
  assert(interpolated == outputCount / 2);
  assert(next <= count);
  assert(outputFrameCount(sourceOptions.duration, sourceOptions.fps) == 520);
}

void checkPortraitOptions() {
  const auto root = std::filesystem::temp_directory_path() /
                    ("otc-upscale-portrait-" +
                     std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
  const auto models = root / "models";
  std::filesystem::create_directories(models);
  std::filesystem::permissions(root, std::filesystem::perms::owner_all,
                               std::filesystem::perm_options::replace);
  std::filesystem::permissions(models, std::filesystem::perms::owner_all,
                               std::filesystem::perm_options::replace);

  auto portrait = validArguments();
  portrait[4] = "1080";
  portrait[6] = "1920";
  portrait[10] = "2160";
  portrait[12] = "3840";
  portrait[18] = "AUTO";
  portrait.insert(portrait.end(), {"--models", models.string(), "--scratch", root.string()});
  auto raw = rawArguments(portrait);
  const auto options = otc::upscale::parseOptions(static_cast<int>(raw.size()), raw.data());
  assert(options.width == 1080 && options.height == 1920);
  assert(options.outputWidth == 2160 && options.outputHeight == 3840);
  assert(otc::upscale::isPortraitFlashTarget(options.outputWidth, options.outputHeight));

  auto cpu = portrait;
  cpu[18] = "CPU";
  assert(rejects(cpu));
  auto wrongTarget = portrait;
  wrongTarget[10] = "1280";
  wrongTarget[12] = "720";
  assert(rejects(wrongTarget));

  auto noSpatial = validArguments();
  noSpatial[4] = "2160";
  noSpatial[6] = "3840";
  noSpatial[10] = "2160";
  noSpatial[12] = "3840";
  auto noSpatialRaw = rawArguments(noSpatial);
  const auto noSpatialOptions =
      otc::upscale::parseOptions(static_cast<int>(noSpatialRaw.size()), noSpatialRaw.data());
  assert(noSpatialOptions.outputWidth == 2160 && noSpatialOptions.outputHeight == 3840);

  // Same-size 4K close-ups still require Flash, but only for bounded intervals.
  auto selective = noSpatial;
  selective[18] = "AUTO";
  selective.insert(selective.end(), {"--models", models.string(), "--scratch", root.string(),
                                      "--spatial-range", "0:1", "--spatial-range", "2:3"});
  auto selectiveRaw = rawArguments(selective);
  const auto selected = otc::upscale::parseOptions(static_cast<int>(selectiveRaw.size()), selectiveRaw.data());
  assert((selected.spatialRanges == std::vector<otc::upscale::SpatialRange>{{0, 1}, {2, 3}}));
  for (const auto* invalid : {"-1:1", "1:1", "2:1", "0:4", "0:1:2", "nan:1", "0"}) {
    auto bad = selective;
    bad.back() = invalid;
    assert(rejects(bad));
  }
  auto noGpu = selective;
  noGpu[18] = "CPU";
  assert(rejects(noGpu));

  // Clip-resolution 16:9 / 9:16 selective zooms are accepted only with --spatial-range.
  auto clipEffects = noSpatial;
  clipEffects[4] = "2560";
  clipEffects[6] = "1440";
  clipEffects[10] = "2560";
  clipEffects[12] = "1440";
  clipEffects[18] = "AUTO";
  clipEffects.insert(clipEffects.end(), {"--models", models.string(), "--scratch", root.string(),
                                         "--spatial-range", "0:1"});
  auto clipRaw = rawArguments(clipEffects);
  const auto clipOptions = otc::upscale::parseOptions(static_cast<int>(clipRaw.size()), clipRaw.data());
  assert(clipOptions.outputWidth == 2560 && clipOptions.outputHeight == 1440);
  assert((clipOptions.spatialRanges == std::vector<otc::upscale::SpatialRange>{{0, 1}}));

  auto clipPortrait = clipEffects;
  clipPortrait[4] = "1080";
  clipPortrait[6] = "1920";
  clipPortrait[10] = "1080";
  clipPortrait[12] = "1920";
  auto clipPortraitRaw = rawArguments(clipPortrait);
  const auto clipPortraitOptions =
      otc::upscale::parseOptions(static_cast<int>(clipPortraitRaw.size()), clipPortraitRaw.data());
  assert(clipPortraitOptions.outputWidth == 1080 && clipPortraitOptions.outputHeight == 1920);

  auto clipNoRange = clipEffects;
  clipNoRange[10] = "2560";
  clipNoRange[12] = "1440";
  clipNoRange.resize(clipNoRange.size() - 2);
  clipNoRange[4] = "1920";
  clipNoRange[6] = "1080";
  assert(rejects(clipNoRange));

  auto clipNon16by9 = clipEffects;
  for (const auto [w, h] : {std::pair{"1440", "1080"}, {"2560", "1080"}, {"3440", "1440"},
                            {"2304", "2304"}, {"126", "126"}, {"128", "128"}, {"130", "130"},
                            {"2", "2"}}) {
    clipNon16by9[4] = w;
    clipNon16by9[6] = h;
    clipNon16by9[10] = w;
    clipNon16by9[12] = h;
    auto nativeRaw = rawArguments(clipNon16by9);
    const auto nativeOpts = otc::upscale::parseOptions(static_cast<int>(nativeRaw.size()), nativeRaw.data());
    assert(otc::upscale::resolveFlashGeometry(nativeOpts).has_value());
  }
  for (const auto [w, h] : {std::pair{"3840", "2178"}, {"1921", "1080"}, {"3840", "3840"}}) {
    clipNon16by9[4] = w;
    clipNon16by9[6] = h;
    clipNon16by9[10] = w;
    clipNon16by9[12] = h;
    assert(rejects(clipNon16by9));
  }
  // H1: every even axis in 2..16 violates RIFE REFLECT padding; 18+ passes.
  const auto dummyRife = root / "dummy-rife.xml";
  { std::ofstream file(dummyRife); file << "<net/>"; }
  for (const auto [w, h, okMixed] : {std::tuple{"2", "2", false}, {"16", "128", false},
                                     {"128", "2", false}, {"18", "18", true},
                                     {"18", "128", true}}) {
    auto mixed = clipEffects;
    mixed[4] = w; mixed[6] = h; mixed[10] = w; mixed[12] = h; mixed[14] = "6";
    mixed.insert(mixed.end(), {"--rife", dummyRife.string()});
    assert(rejects(mixed) == !okMixed);
  }
  // A 60 fps zoom with a 60 fps output adds no frames, so a supplied --rife does not
  // impose RIFE's geometry limit: FlashVSR+ upscales every real frame of the zoom.
  {
    auto zoom60 = clipEffects;
    zoom60[4] = "16"; zoom60[6] = "128"; zoom60[10] = "16"; zoom60[12] = "128";
    zoom60[8] = "60"; zoom60[14] = "60";
    zoom60.back() = "0:3";
    zoom60.insert(zoom60.end(), {"--rife", dummyRife.string()});
    assert(!rejects(zoom60));
  }

  std::filesystem::remove_all(root);
}

void checkPortraitNonSpatialInputBypass() {
  otc::upscale::Options options;
  options.width = 2;
  options.height = 3;
  options.outputWidth = 2160;
  options.outputHeight = 3840;
  const otc::upscale::RgbFrame source{
      2, 3,
      {1U, 2U, 3U, 4U, 5U, 6U,
       7U, 8U, 9U, 10U, 11U, 12U,
       13U, 14U, 15U, 16U, 17U, 18U}};
  const std::string input(reinterpret_cast<const char*>(source.pixels.data()),
                          source.pixels.size());
  std::istringstream inputStream(input);
  auto* oldInput = std::cin.rdbuf(inputStream.rdbuf());
  std::cin.clear();
  otc::upscale::stopRequested = 0;
  otc::upscale::InputReader reader{options, 1U, 0U, {}};
  const auto frame = reader.next(false);
  std::cin.rdbuf(oldInput);
  std::cin.clear();
  assert(frame.has_value());
  const auto expected = otc::upscale::resizeRgb(source, options.outputWidth, options.outputHeight);
  assert(frame->frame.width == options.outputWidth &&
         frame->frame.height == options.outputHeight);
  assert(frame->frame.pixels == expected.pixels);
}

struct Rendered final {
  std::vector<std::uint64_t> flashed;  // source indices that reached FlashVSR+, in order
  std::vector<int> output;  // the source value of each output frame, -1 where RIFE makes it
  bool rife = false;
};

// 60 fps in and out, 2x1 gray frames of values[i], through the worker's own
// InputReader, InterpolationWindow and output-slot choice. With flash, the whole clip is one
// Flash range; FlashVideoController needs a GPU, so a stand-in in its place records what it
// would receive. The test has no RIFE runtime: a slot that asks for RIFE is marked -1.
Rendered renderValues(const std::vector<int>& values, std::vector<otc::upscale::SpatialRange> interpolation,
                      bool flash, std::vector<std::uint64_t> cutFrames = {}) {
  using namespace otc::upscale;
  std::string bytes;
  for (const int value : values) bytes.append(6U, static_cast<char>(value));  // gray: luma = value
  Options options;
  options.width = options.outputWidth = 2;
  options.height = options.outputHeight = 1;
  options.fps = options.outputFps = 60.0;
  options.duration = static_cast<double>(values.size()) / 60.0;
  options.rifeModel = "rife.xml";
  if (flash) options.spatialRanges = {{0U, values.size()}};
  options.interpolationRanges = std::move(interpolation);
  options.cutFrames = std::move(cutFrames);
  std::istringstream in(bytes);
  auto* oldIn = std::cin.rdbuf(in.rdbuf());
  std::cin.clear();
  stopRequested = 0;
  InputReader input{options, values.size(), 0U, {}};
  Rendered result;
  SpatialRangeReader spatial(options.spatialRanges, [&] { return input.next(true); },
      [&](SpatialRange, SpatialRangeReader::Reader source) -> SpatialRangeReader::Reader {
        return [&result, source = std::move(source)]() mutable {
          auto frame = source();
          if (frame) result.flashed.push_back(frame->index);
          return frame;
        };
      });
  InterpolationWindow window{options.fps, [&](const SourceFrame*) { return flash ? spatial.next() : input.next(false); },
                             {}, {}, false, options.outputFps};
  assert(window.initialize());
  result.rife = needsRife(options, values.size());
  for (std::size_t slot = 0U; slot < values.size(); ++slot) {
    const double time = static_cast<double>(slot) / options.outputFps;
    window.ensureRight(time);
    const RgbFrame* frame = &window.left->frame;
    if (window.right) {
      const double left = window.timestamp(window.left->index);
      const double right = window.timestamp(window.right->index);
      double alpha = std::clamp((time - left) / (right - left), 0.0, 1.0);
      const bool hold = window.right->cutBefore || window.holdsGap();
      if (hold && time < right - kTimeEpsilon) alpha = 0.0;
      std::shared_ptr<RgbFrame> generated;
      try {
        frame = processBaseFrame(window.left->frame, window.right->frame, alpha, result.rife && !hold, nullptr, generated);
      } catch (const std::runtime_error&) {
        frame = nullptr;
      }
    }
    result.output.push_back(frame ? frame->pixels[0] : -1);
  }
  std::cin.rdbuf(oldIn);
  std::cin.clear();
  return result;
}

// Exact repeats (user, 2026-12-24): on a run that loads RIFE, a lone repeated frame (A A B)
// becomes RIFE's frame between A and B; longer runs are real pauses, and cuts stay exact.
// Each clip ends in a one-frame slower clip (an interpolation range), so RIFE is loaded as in
// a 60 fps timeline that also holds a slower clip; its range start is an edit cut.
void checkExactRepeatsRule() {
  const auto smoothed = [](std::vector<int> values) {
    const auto r = renderValues(values, {{values.size() - 1U, values.size()}}, false);
    assert(r.rife); return r.output;
  };
  // Low-contrast A A | B: explicit --cut-frames keeps the second A; uncut A A B replaces it with RIFE (-1).
  assert((renderValues({10, 10, 12, 50}, {{3U, 4U}}, false).output == std::vector<int>{10, -1, 12, 50}));
  assert((renderValues({10, 10, 12, 50}, {{3U, 4U}}, false, {2U}).output == std::vector<int>{10, 10, 12, 50}));
  assert((smoothed({10, 20, 20, 40, 50, 90}) == std::vector<int>{10, 20, -1, 40, 50, 90}));
  assert((smoothed({10, 20, 20, 20, 40, 90}) == std::vector<int>{10, 20, 20, 20, 40, 90}));
  assert((smoothed({10, 20, 20, 220, 230, 240}) == std::vector<int>{10, 20, 20, 220, 230, 240}));
  assert((smoothed({0, 0, 20, 20, 40, 40, 60, 60, 80, 90}) == std::vector<int>{0, -1, 20, -1, 40, -1, 60, -1, 80, 90}));
  assert((smoothed({0, 10, 20, 30, 40, 90}) == std::vector<int>{0, 10, 20, 30, 40, 90}));
}

void checkMovingSameSizeFramesAndEndpointSelection() {
  constexpr int width = 64;
  constexpr int height = 48;
  std::vector<std::uint8_t> pixels(static_cast<std::size_t>(width) * height * 3U);
  for (std::size_t index = 0; index < pixels.size(); ++index)
    pixels[index] = static_cast<std::uint8_t>((index * 37U + 11U) & 0xffU);
  const auto* originalStorage = pixels.data();
  otc::upscale::RgbFrame source{width, height, std::move(pixels)};

  // Same-size preparation must transfer the already packed RGB allocation;
  // copying this buffer once per source frame dominates long native streams.
  auto prepared = otc::upscale::resizeRgb(std::move(source), width, height);
  assert(prepared.width == width && prepared.height == height);
  assert(prepared.pixels.data() == originalStorage);
  assert(prepared.pixels.size() == static_cast<std::size_t>(width) * height * 3U);

  const otc::upscale::RgbFrame first{1, 1, {1U, 2U, 3U}};
  const otc::upscale::RgbFrame second{1, 1, {4U, 5U, 6U}};
  std::shared_ptr<otc::upscale::RgbFrame> generated;
  auto* selected = otc::upscale::processBaseFrame(
      first, second, 0.0, false, nullptr, generated);
  assert(selected == &first && !generated);
  selected = otc::upscale::processBaseFrame(
      first, second, 1.0, false, nullptr, generated);
  assert(selected == &second && !generated);
  selected = otc::upscale::processBaseFrame(
      first, second, 0.5, false, nullptr, generated);
  assert(selected == &second && !generated);
}

void checkRifeReshapeAndResume() {
  // A tiny packed-7 model returns the first RGB image. Its original static
  // extent deliberately differs from the worker's requested frame geometry.
  auto input = std::make_shared<ov::opset13::Parameter>(ov::element::f32, ov::Shape{1, 7, 2, 2});
  auto split = std::make_shared<ov::opset13::Split>(input, ov::opset13::Constant::create(ov::element::i64, {}, {1}), 7);
  auto rgb = std::make_shared<ov::opset13::Concat>(ov::OutputVector{split->output(0), split->output(1), split->output(2)}, 1);
  auto model = std::make_shared<ov::Model>(ov::OutputVector{rgb}, ov::ParameterVector{input});
  ov::Core core;
  otc::upscale::RifeSession session(core, std::move(model), "CPU", 4, 4);
  const otc::upscale::RgbFrame first{4, 4, std::vector<std::uint8_t>(48, 42)};
  const otc::upscale::RgbFrame second{4, 4, std::vector<std::uint8_t>(48, 99)};
  assert(session.inferPooled(first, second, .5F)->pixels == first.pixels);
  session.suspend();
  assert(session.inferPooled(first, second, .5F)->pixels == first.pixels);
}

// Real source frames are never discarded (user, 2026-12-24): FlashVSR+ upscales every
// source frame in order, and RIFE only adds frames, for a faster output clock or inside
// slow-motion (interpolation) ranges.
void checkFlashGetsEverySourceFrame() {
  // Frames 3, 5 and 7 repeat their predecessor, like 30 fps footage on a 60 fps clock.
  const std::vector<int> values{0, 10, 20, 20, 40, 40, 60, 60, 80};
  std::vector<std::uint64_t> every(values.size());
  for (std::size_t index = 0U; index < every.size(); ++index) every[index] = index;

  // Without an interpolation range RIFE is not loaded: every output frame is FlashVSR+'s
  // upscale of its own source frame, repeats included.
  const auto plain = renderValues(values, {}, true);
  assert(!plain.rife && plain.flashed == every && plain.output == values);
  // A slow-motion range [2, 8): FlashVSR+ still gets every frame. RIFE replaces only the
  // repeats inside the range and holds at the range's edit boundary before frame 8.
  const auto slow = renderValues(values, {{2U, 8U}}, true);
  assert(slow.rife && slow.flashed == every);
  assert((slow.output == std::vector<int>{0, 10, 20, -1, 40, -1, 60, 60, 80}));
}

void checkSpatialGapsEditBoundariesAndFrameCounts() {
  using namespace otc::upscale;
  // N1: selective Flash gaps format raw source frames to the target contract before output.
  const auto checkGapGeometry = [](int srcW, int srcH, int outW, int outH, bool rotatePortrait) {
    std::size_t read = 0U;
    auto source = [&]() -> std::optional<SourceFrame> {
      if (read == 3U) return std::nullopt;
      std::vector<std::uint8_t> pixels(static_cast<std::size_t>(srcW) * srcH * 3U, 10U);
      pixels[0] = 250U; // asymmetric top-left pixel
      return SourceFrame{read++, RgbFrame{srcW, srcH, std::move(pixels)}, false};
    };
    auto formatBypass = [&](RgbFrame&& frame) -> RgbFrame {
      auto landscape = rotatePortrait ? rotateRgb90(frame, Rotation90::clockwise) : std::move(frame);
      return resizeRgb(std::move(landscape), rotatePortrait ? 3840 : outW, rotatePortrait ? 2160 : outH);
    };
    SpatialRangeReader reader({{1, 2}}, source,
        [&](SpatialRange, SpatialRangeReader::Reader inner) {
          return [inner = std::move(inner), &formatBypass]() mutable -> std::optional<SourceFrame> {
            auto f = inner();
            if (f) f->frame = formatBypass(std::move(f->frame));
            return f;
          };
        }, formatBypass);
    for (std::size_t i = 0U; i < 3U; ++i) {
      auto frame = reader.next();
      assert(frame.has_value());
      auto out = rotatePortrait ? rotateRgb90(frame->frame, Rotation90::counterClockwise) : std::move(frame->frame);
      assert(out.width == outW && out.height == outH);
    }
  };
  checkGapGeometry(1080, 1920, 2160, 3840, true);
  checkGapGeometry(2160, 3840, 2160, 3840, true);
  checkGapGeometry(2560, 1440, 3840, 2160, false);

  // N4: InputReader marks edit boundary crossing out of interpolationRanges (and abutting ranges).
  {
    auto runBoundary = [](const std::vector<std::uint8_t>& values,
                          const std::vector<SpatialRange>& ranges) {
      std::string rawBytes;
      for (auto v : values) { rawBytes.push_back(static_cast<char>(v)); rawBytes.push_back(0); rawBytes.push_back(0); }
      std::istringstream in(rawBytes);
      auto* oldIn = std::cin.rdbuf(in.rdbuf());
      std::cin.clear();
      Options opts;
      opts.width = 1; opts.height = 1; opts.outputWidth = 1; opts.outputHeight = 1;
      opts.fps = 30.0; opts.outputFps = 60.0; opts.duration = static_cast<double>(values.size()) / 30.0;
      opts.interpolationRanges = ranges;
      InputReader reader{opts, values.size(), 0U, {}};
      std::vector<bool> cuts;
      while (auto f = reader.next(false)) cuts.push_back(f->cutBefore);
      std::cin.rdbuf(oldIn);
      std::cin.clear();
      return cuts;
    };
    const auto afterEnd = runBoundary({10, 10, 50}, {{0, 2}});
    assert(afterEnd.size() == 3U && !afterEnd[0] && !afterEnd[1] && afterEnd[2]);
    const auto abutting = runBoundary({10, 10, 50, 50}, {{0, 2}, {2, 4}});
    assert(abutting.size() == 4U && !abutting[0] && !abutting[1] && abutting[2] && !abutting[3]);
  }

  // B3 + N8: explicit --source-frames / --output-frames lazily bypass duration*fps overflow.
  auto counted = validArguments();
  counted.insert(counted.end(), {"--source-frames", "1200", "--output-frames", "1200"});
  auto raw = rawArguments(counted);
  const auto opts = parseOptions(static_cast<int>(raw.size()), raw.data());
  assert(opts.sourceFrames == 1200U && opts.outputFrames == 1200U);
  auto largeClock = validArguments();
  largeClock[8] = "1000";
  largeClock[14] = "1000";
  largeClock[16] = "10001";
  largeClock.insert(largeClock.end(), {"--source-frames", "5", "--output-frames", "5"});
  auto rawLarge = rawArguments(largeClock);
  const auto lazyOpts = parseOptions(static_cast<int>(rawLarge.size()), rawLarge.data());
  assert(lazyOpts.sourceFrames == 5U && lazyOpts.outputFrames == 5U);
  auto badCount = validArguments();
  badCount.insert(badCount.end(), {"--source-frames", "0"});
  assert(rejects(badCount));
  auto badCountNeg = validArguments();
  badCountNeg.insert(badCountNeg.end(), {"--output-frames", "-5"});
  assert(rejects(badCountNeg));
}

}  // namespace

int main() {
  assert(otc::upscale::looksIntelGpuName("Intel(R) Arc(TM) B580 Graphics"));
  assert(otc::upscale::looksIntelGpuName("INTEL UHD Graphics"));
  assert(!otc::upscale::looksIntelGpuName("NVIDIA GeForce RTX 5060 Ti"));
  assert(!otc::upscale::looksIntelGpuName("AMD Radeon Graphics"));
  assert(!otc::upscale::looksIntelGpuName("Unknown Intel-compatible device"));
  using namespace otc::upscale;
  assert(isExplicitGpu("GPU.0"));
  assert(isExplicitGpu("GPU.12"));
  for (const auto* invalid : {"GPU", "GPU.", "GPU.x", "GPU.-1", "GPU.0.1",
                              "MULTI:CPU,GPU.0", "gpu.0"})
    assert(!isExplicitGpu(invalid));

  auto valid = validArguments();
  auto raw = rawArguments(valid);
  const auto options = parseOptions(static_cast<int>(raw.size()), raw.data());
  assert(options.mode == FlashMode::turbo);
  valid[2] = "base";
  raw = rawArguments(valid);
  assert(parseOptions(static_cast<int>(raw.size()), raw.data()).mode == FlashMode::base);

  auto invalidMode = validArguments();
  invalidMode[2] = "temporal";
  assert(rejects(invalidMode));
  auto invalidDevice = validArguments();
  invalidDevice.back() = "GPU";
  assert(rejects(invalidDevice));
  auto invalidSpatialCpu = validArguments();
  invalidSpatialCpu[10] = "3840";
  invalidSpatialCpu[12] = "2160";
  assert(rejects(invalidSpatialCpu));
  auto invalidSpatialTarget = validArguments();
  invalidSpatialTarget[10] = "1280";
  invalidSpatialTarget[12] = "720";
  invalidSpatialTarget[18] = "AUTO";
  invalidSpatialTarget.insert(invalidSpatialTarget.end(), {"--models", ".", "--scratch", "/"});
  assert(rejects(invalidSpatialTarget));
  auto invalidScratch = validArguments();
  invalidScratch[10] = "3840";
  invalidScratch[12] = "2160";
  invalidScratch[18] = "AUTO";
  invalidScratch.insert(invalidScratch.end(), {"--models", ".", "--scratch", "relative"});
  assert(rejects(invalidScratch));
  auto invalidRife = validArguments();
  invalidRife[14] = "6";
  invalidRife.push_back("--rife");
  invalidRife.push_back("/does/not/exist/model.xml");
  assert(rejects(invalidRife));

  checkRgbRotation();
  checkRgbRounding();
  checkAlignedInterpolationClock();
  checkFlashGetsEverySourceFrame();
  checkPortraitOptions();
  checkPortraitNonSpatialInputBypass();
  checkExactRepeatsRule();
  checkMovingSameSizeFramesAndEndpointSelection();

  // Keep workerMain's first sync_with_stdio call from replacing the captured
  // stream buffers used by the no-feature passthrough checks.
  std::ios::sync_with_stdio(false);
  const std::string rgb("abcdefghijklmnopqr", 18);
  const auto pass = runPassthrough(rgb);
  assert(pass.exit == 0);
  assert(pass.output == rgb);
  assert(pass.errors.find("starting") != std::string::npos);
  const auto slowerOutputClock = runPassthrough(rgb, "1");
  assert(slowerOutputClock.exit == 0 && slowerOutputClock.output == rgb.substr(0, 6));

  // Near-60 conversion must now request RIFE, not silently repeat frames.
  for (const auto rate : {51, 59}) {
    std::string frames;
    for (int i = 0; i < rate; ++i) frames.append(6, static_cast<char>(i));
    const auto inputFps = std::to_string(rate);
    const auto converted = runPassthrough(frames, "60", inputFps.c_str());
    assert(converted.exit != 0 && converted.output.empty());
    assert(converted.errors.find("--rife") != std::string::npos);
    assert(converted.errors.find("rife-device") == std::string::npos);
  }

  const auto empty = runPassthrough("");
  assert(empty.exit == 1 && empty.output.empty() &&
         empty.errors.find("source ended") != std::string::npos);
  const auto truncated = runPassthrough(rgb.substr(0, 12));
  assert(truncated.exit == 1 && truncated.errors.find("source ended") != std::string::npos &&
         truncated.output.size() < rgb.size());
  const auto partial = runPassthrough(rgb.substr(0, 13));
  assert(partial.exit == 1 && partial.errors.find("partial RGB24") != std::string::npos);

  // Hoisting horizontal coordinates must preserve the established bilinear
  // resize byte for byte, including clamped edges and non-integer ratios.
  for (const auto dimensions : {std::array<int, 4>{7, 5, 13, 9},
                               std::array<int, 4>{13, 9, 7, 5},
                               std::array<int, 4>{1, 2, 9, 7}}) {
    const auto [sw, sh, dw, dh] = dimensions;
    otc::upscale::RgbFrame frame{sw, sh, std::vector<std::uint8_t>(sw * sh * 3)};
    for (std::size_t i = 0; i < frame.pixels.size(); ++i) frame.pixels[i] = (i * 37 + 19) % 256;
    std::vector<std::uint8_t> expected(dw * dh * 3);
    for (int y = 0; y < dh; ++y) for (int x = 0; x < dw; ++x) {
      const double sy = (static_cast<double>(y) + 0.5) * sh / static_cast<double>(dh) - 0.5;
      const double sx = (static_cast<double>(x) + 0.5) * sw / static_cast<double>(dw) - 0.5;
      const int y0 = std::clamp(static_cast<int>(std::floor(sy)), 0, sh - 1);
      const int x0 = std::clamp(static_cast<int>(std::floor(sx)), 0, sw - 1);
      const int y1 = std::clamp(y0 + 1, 0, sh - 1), x1 = std::clamp(x0 + 1, 0, sw - 1);
      const double fy = std::clamp(sy - y0, 0.0, 1.0), fx = std::clamp(sx - x0, 0.0, 1.0);
      for (int c = 0; c < 3; ++c) {
        const double top = frame.pixels[(y0 * sw + x0) * 3 + c] * (1 - fx) + frame.pixels[(y0 * sw + x1) * 3 + c] * fx;
        const double bottom = frame.pixels[(y1 * sw + x0) * 3 + c] * (1 - fx) + frame.pixels[(y1 * sw + x1) * 3 + c] * fx;
        expected[(y * dw + x) * 3 + c] = std::clamp(std::lround(top * (1 - fy) + bottom * fy), 0L, 255L);
      }
    }
    assert(otc::upscale::resizeRgb(frame, dw, dh).pixels == expected);
  }

  // Cancellation is observable between GPU requests, without reading stdin
  // or constructing a device. A missing marker must not cancel ordinary work.
  const auto marker = std::filesystem::temp_directory_path() /
      ("otc-upscale-cancel-" + std::to_string(::getpid()));
  std::filesystem::remove(marker);
  otc::upscale::stopRequested = 0;
  assert(!otc::upscale::cancellationRequested(marker));
  { std::ofstream file(marker); file << "cancel"; }
  bool cancelled = false;
  try { otc::upscale::checkCancellation(marker); }
  catch (const std::runtime_error&) { cancelled = true; }
  assert(cancelled && otc::upscale::stopRequested != 0);
  std::filesystem::remove(marker);
  otc::upscale::stopRequested = 0;

  // B4: verify --verify-capability native-resolution exits 0 and unknown rejects.
  {
    auto runCap = [](const char* cap) {
      std::vector<std::string> args{"otc-upscale", "--verify-capability", cap};
      auto raw = rawArguments(args);
      std::ostringstream err;
      auto* oldErr = std::cerr.rdbuf(err.rdbuf());
      const int code = workerMain(static_cast<int>(raw.size()), raw.data());
      std::cerr.rdbuf(oldErr);
      return std::pair{code, err.str()};
    };
    const auto [okCode, okErr] = runCap("native-resolution");
    assert(okCode == 0 && okErr.find("capability-verified native-resolution") != std::string::npos);
    const auto [badCode, badErr] = runCap("unknown-cap");
    assert(badCode != 0 && badErr.find("unknown capability") != std::string::npos);
  }

  checkRifeReshapeAndResume();
  checkSpatialGapsEditBoundariesAndFrameCounts();

  std::cout << "PASS CPU-only Flash CLI parsing, strict spatial/device guards, "
               "passthrough, truncation, and partial-frame behavior\n";
}
