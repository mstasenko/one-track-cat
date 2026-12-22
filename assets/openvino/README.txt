OpenVINO reorder-cache GPU plugin recipe
=========================================

This directory contains the small source patch used by the FlashVSR+ worker's
process-private executable reuse, enabled by the default Upscale pack recipe.
The source identity is intentionally
pinned: with no `--source`, the builder creates
`dist/upscale-pack-cache/openvino-source` using a filtered clone, fetches the exact
commit, and initializes the required GPU submodules.  It never accepts an
arbitrary binary override.

Pinned inputs
-------------

* OpenVINO fork: `https://github.com/mstasenko/openvino.git`
  (branch `otc-2026.5.1`, upstream tag `2026.5.1` + 1 commit preserving
  oneDNN reorder weight descriptors across model cache imports)
* OpenVINO source commit:
  `c44848bb646c44fd7dd0e5a08a8043299126a1e4`
* OpenVINO build identity: `2026.5.1-23908-ab249a03430`
* SDK wheel: `2026.5.1` (the artifact and SHA are read from
  `scripts/upscale-pack-pins.mjs`)
* GPU runtime: OpenCL (`GPU_RT_TYPE=OCL`)

The builder verifies the source commit, rejects any tracked or untracked
changes, checks the initialized GPU-build submodule revisions against the
source gitlinks, and stages a clean copy for the build.  It does not inspect
or use the research worktree or any private absolute path.

Preparing a source checkout
---------------------------

An explicit source checkout is useful for offline/reviewed builds.  Use a
disposable checkout and verify the revision before invoking the builder.
Recursive submodule initialization is required; the builder then checks the
GPU-build submodules itself.

    git clone https://github.com/mstasenko/openvino.git openvino-reorder-cache
    git -C openvino-reorder-cache checkout --detach \
      c44848bb646c44fd7dd0e5a08a8043299126a1e4
    git -C openvino-reorder-cache submodule update --init --recursive
    git -C openvino-reorder-cache rev-parse HEAD

Omitting `--source` performs the equivalent pinned fetch into
`dist/upscale-pack-cache/openvino-source`; it does not follow a branch or accept a
different remote revision.  An existing canonical directory is validated and
is never replaced automatically.

Build
-----

The pinned wheel must already be authenticated and extracted by the pack
recipe when `--sdk-root` is supplied.  The output is a new regular ELF file;
the adjacent `.buildreceipt.json` records the actual output SHA and size,
source URL/commit/submodule provenance, compiler versions, build flags, and wheel
pin.  A rebuild is not expected to retain a prior plugin SHA.

    python3 scripts/build-openvino-gpu.py \
      --source /path/to/openvino-reorder-cache \
      --sdk-root /path/to/extracted-sdk \
      --build dist/upscale-pack-cache/openvino-gpu-build \
      --out dist/upscale-pack-cache/artifacts/libopenvino_intel_gpu_plugin-otc-reorder-cache.so

The build is deliberately limited to the `openvino_intel_gpu_plugin` target,
with non-GPU plugins, frontends, bindings, samples, and tests disabled.  It
uses two build jobs. The fetch includes xbyak (configured by upstream even in
GPU-only builds) and the pinned OpenCL loader fallback, not just GPU headers.
The caller must run it under an external memory limit of
at most 6 GiB (for example, a constrained build VM/container); the recipe does
not attempt to reset or reclaim host resources. The build prefers system OpenCL
development files, with the pinned source loader as upstream's fallback, and
uses the extracted SDK TBB configuration when `--sdk-root` is
given; the TBBBind static fallback is disabled so configuration does not fetch
an unpinned dependency.  The final plugin has only `$ORIGIN` RUNPATH, so its runtime libraries
must be staged beside it or otherwise be available through the normal system
loader policy.

Relocating a qualified plugin
------------------------------

When a qualified relocatable plugin is pinned in `scripts/upscale-pack-pins.mjs`,
the optional `--from-plugin` mode accepts only that exact SHA, removes its
private build RUNPATH, sets `$ORIGIN`, and emits a new receipt.  The resulting
SHA is a new artifact identity and still requires fresh qualification before
publication.

    python3 scripts/build-openvino-gpu.py \
      --from-plugin /path/to/libopenvino_intel_gpu_plugin.so \
      --build dist/upscale-pack-cache/openvino-gpu-relocate \
      --out dist/upscale-pack-cache/artifacts/libopenvino_intel_gpu_plugin-otc-reorder-cache.so

This mode is not a substitute for the source recipe and does not make a
historical timing receipt a shipped-product claim.

License and source availability
-------------------------------

OpenVINO and this narrow source change remain available under the upstream
Apache-2.0 terms.  Keep the fork source URL, exact commit, and third-party
notices with release provenance.  Do not distribute the private research
checkout or its build tree as a dependency of the application.
