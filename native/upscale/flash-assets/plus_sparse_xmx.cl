#define OTC_SLM_REPEAT8_REUSE 1
// The operation's attribute binds packed operands and kernel layout together.
#ifndef OTC_PACKED_KV
#define OTC_PACKED_KV 0
#endif
// Selected-block BF16 attention, with the direct and split-key entries in one
// source. The canonical path is the SIMD16/2D implementation selected for
// devices exposing Intel's 2D block-I/O capability.
// OTC_A770_SG8 selects the scalar-load SIMD8 path. The canonical XML uses a
// 16-work-item group; the capability-selected scalar-subgroup split-partial
// XML uses 128 work items. Split partial reuses K/V across eight query rows in
// one subgroup; direct and merge use two four-row subgroups.
#pragma OPENCL EXTENSION cl_intel_subgroup_matrix_multiply_accumulate : enable
#pragma OPENCL EXTENSION cl_intel_bfloat16_conversions : enable

#if !defined(OTC_A770_SG8) && !defined(cl_intel_subgroup_2d_block_io)
// Devices without Intel's 2D block extension select the SG8 scalar path from
// the capability macro rather than requiring a device name or a second source
// file. A caller may still define OTC_A770_SG8
// explicitly when compiling a capability probe.
#define OTC_A770_SG8 1
#endif

// OpenVINO supplies layout arrays as compound literals. Use its identical
// initializer as a vector so fixed-index reads fold to constants, not GPU loads.
// Keep the already-qualified SIMD16 path and standalone metadata unchanged.
#if defined(OTC_A770_SG8) && defined(INPUT0_DIMS_INIT)
#undef INPUT0_DIMS
#define INPUT0_DIMS ((long4)INPUT0_DIMS_INIT)
#undef INPUT1_DIMS
#define INPUT1_DIMS ((long4)INPUT1_DIMS_INIT)
#undef OUTPUT0_DIMS
#define OUTPUT0_DIMS ((long4)OUTPUT0_DIMS_INIT)
#undef INPUT0_PITCHES
#define INPUT0_PITCHES ((long4)INPUT0_PITCHES_INIT)
#undef INPUT1_PITCHES
#define INPUT1_PITCHES ((long4)INPUT1_PITCHES_INIT)
#undef OUTPUT0_PITCHES
#define OUTPUT0_PITCHES ((long4)OUTPUT0_PITCHES_INIT)
#if !defined(OTC_PACK_KV) && !defined(OTC_SPLIT_MERGE)
#undef INPUT2_DIMS
#define INPUT2_DIMS ((long4)INPUT2_DIMS_INIT)
#undef INPUT3_DIMS
#define INPUT3_DIMS ((long4)INPUT3_DIMS_INIT)
#undef INPUT2_PITCHES
#define INPUT2_PITCHES ((long4)INPUT2_PITCHES_INIT)
#undef INPUT3_PITCHES
#define INPUT3_PITCHES ((long4)INPUT3_PITCHES_INIT)
#endif
#endif

#if defined(OTC_A770_SG8)
#pragma OPENCL EXTENSION cl_intel_subgroups : enable
#endif

#if !defined(OTC_A770_SG8)
#ifdef cl_intel_subgroup_2d_block_io
#pragma OPENCL EXTENSION cl_intel_subgroup_2d_block_io : enable
#else
#error "The SIMD16 path requires cl_intel_subgroup_2d_block_io"
#endif
#endif

#ifndef cl_intel_subgroup_matrix_multiply_accumulate
#error "BF16 DPAS is required"
#endif
#ifndef cl_intel_bfloat16_conversions
#error "BF16 conversion intrinsics are required"
#endif
#if defined(OTC_A770_SG8) && !defined(cl_intel_subgroups)
#error "Subgroup shuffle/reduction intrinsics are required"
#endif

#if defined(OTC_SLM_REPEAT8_REUSE) && defined(OTC_A770_SG8) && \
    defined(OTC_SPLIT_PARTIAL) && OTC_PACKED_KV
#define OTC_SLM_REPEAT8_ACTIVE 1
#pragma OPENCL EXTENSION cl_intel_subgroup_local_block_io : enable
#else
#define OTC_SLM_REPEAT8_ACTIVE 0
#endif

#ifndef OTC_SPLIT_KEY
#define OTC_SPLIT_KEY 4
#endif
#if OTC_SPLIT_KEY != 2 && OTC_SPLIT_KEY != 4 && OTC_SPLIT_KEY != 8
#error "Only reviewed split counts 2, 4 and 8 are admitted"
#endif

#if defined(OTC_A770_SG8)
#if OTC_SLM_REPEAT8_ACTIVE
#define OTC_ROWS 8
typedef int8 otc_a_t;
typedef float8 otc_f_t;
#elif defined(OTC_SPLIT_PARTIAL) && !OTC_PACKED_KV
#define OTC_ROWS 8
typedef int8 otc_a_t;
typedef float8 otc_f_t;
#else
#define OTC_ROWS 4
typedef int4 otc_a_t;
typedef float4 otc_f_t;
#endif
#define OTC_OUT_TILES 16
#define OTC_KEY_GROUPS 4
#define OTC_GROUP_SIZE 8
#else
#define OTC_ROWS 8
#define OTC_OUT_TILES 8
#define OTC_KEY_GROUPS 2
#define OTC_GROUP_SIZE 16
typedef short8 otc_a_t;
typedef float8 otc_f_t;
#endif
typedef int8 otc_b_t;

// Every raw pair is two adjacent BF16 words.  Keeping this helper in terms
// of words, rather than converting through half, is important for signed zero
// and subnormal values in the attention inputs.
#if !defined(OTC_PACK_KV)
inline uint otc_pair(__global const ushort *p, size_t base, uint row,
                     uint column, uint row_pitch) {
    const size_t at = base + (size_t)row * row_pitch + column;
    return (uint)p[at] | ((uint)p[at + 1] << 16);
}

#if defined(OTC_A770_SG8)
inline uint otc_vertical_pair(__global const ushort *p, size_t base, uint row, uint col, uint pitch) {
    const size_t at = base + (size_t)row * pitch + col;
    return (uint)p[at] | ((uint)p[at + pitch] << 16);
}

inline otc_a_t otc_load_query(__global const ushort *q, size_t base, uint tile, uint pitch, uint lane) {
    otc_a_t result;
    for (uint row = 0; row < OTC_ROWS; ++row)
        result[row] = as_int(otc_pair(q, base, row, tile * 16 + lane * 2, pitch));
    return result;
}

inline otc_b_t otc_load_key(__global const ushort *k, size_t base, uint start, uint group, uint tile, uint pitch, uint lane
#if OTC_SLM_REPEAT8_ACTIVE
                            , __local const uint *k_cache
#endif
                            ) {
#if OTC_SLM_REPEAT8_ACTIVE
    return as_int8(intel_sub_group_block_read8(k_cache + (group * 8 + tile) * 64));
#elif OTC_PACKED_KV && (defined(OTC_SPLIT_PARTIAL) || defined(OTC_CROSS_PV_SPLIT))
    const size_t rel = base - INPUT1_OFFSET, blk = rel / INPUT1_PITCHES[0], hd = (rel % INPUT1_PITCHES[0]) / INPUT1_PITCHES[2];
    const size_t at = INPUT1_OFFSET + (hd * INPUT1_DIMS[0] + blk) * 16384 + ((start + group * 8) / 8) * 1024 + tile * 128;
    return as_int8(intel_sub_group_block_read8((__global const uint *)(k + at)));
#else
    otc_b_t result;
    for (uint i = 0; i < 8; ++i) result[i] = as_int(otc_pair(k, base, start + group * 8 + lane, tile * 16 + i * 2, pitch));
    return result;
#endif
}

inline otc_b_t otc_load_value(__global const ushort *v, size_t base, uint start, uint group, uint tile, uint pitch, uint lane
#if OTC_SLM_REPEAT8_ACTIVE
                              , __local const uint *v_cache
#endif
                              ) {
#if OTC_SLM_REPEAT8_ACTIVE
    return as_int8(intel_sub_group_block_read8(v_cache + (group * 16 + tile) * 64));
#elif OTC_PACKED_KV && (defined(OTC_SPLIT_PARTIAL) || defined(OTC_CROSS_PV_SPLIT))
    const size_t rel = base - INPUT2_OFFSET, blk = rel / INPUT2_PITCHES[0], hd = (rel % INPUT2_PITCHES[0]) / INPUT2_PITCHES[2];
    const size_t at = INPUT2_OFFSET + (hd * INPUT2_DIMS[0] + blk) * 16384 + ((start + group * 16) / 16) * 2048 + tile * 128;
    return as_int8(intel_sub_group_block_read8((__global const uint *)(v + at)));
#else
    otc_b_t result;
    for (uint i = 0; i < 8; ++i) result[i] = as_int(otc_vertical_pair(v, base, start + group * 16 + i * 2, tile * 8 + lane, pitch));
    return result;
#endif
}

inline otc_a_t otc_pack_probability(otc_f_t first, otc_f_t second, uint lane) {
    otc_a_t result;
    const uint pair_lane = (lane & 3) * 2, shift = (lane & 4) << 2;
    for (uint row = 0; row < OTC_ROWS; ++row) {
        const uint ab = (uint)intel_convert_bfloat16_as_ushort(first[row]) |
            ((uint)intel_convert_bfloat16_as_ushort(second[row]) << 16);
        const uint p0 = intel_sub_group_shuffle(ab, pair_lane);
        const uint p1 = intel_sub_group_shuffle(ab, pair_lane + 1);
        result[row] = as_int(((p0 >> shift) & 0xffffu) | (((p1 >> shift) & 0xffffu) << 16));
    }
    return result;
}
#else
inline otc_a_t otc_load_query(__global const ushort *q, size_t base, uint tile, uint pitch, uint lane) {
    otc_a_t result;
    intel_sub_group_2d_block_read_16b_8r16x1c((__global void *)(q + base), 256, 8, 256, (int2)(tile * 16, 0), (__private ushort *)&result);
    return result;
}
inline otc_b_t otc_load_key(__global const ushort *k, size_t base, uint start, uint group, uint tile, uint pitch, uint lane) {
    otc_b_t result;
    intel_sub_group_2d_block_read_transpose_32b_16r8x1c(
        (__global void *)(k + base), 256, 128, 2 * pitch, (int2)(tile * 8, start + group * 16), (__private uint *)&result);
    return result;
}
inline otc_b_t otc_load_value(__global const ushort *v, size_t base, uint start, uint group, uint tile, uint pitch, uint lane) {
    otc_b_t result;
    intel_sub_group_2d_block_read_transform_16b_16r16x1c(
        (__global void *)(v + base), 256, 128, 2 * pitch, (int2)(tile * 16, start + group * 16), (__private uint *)&result);
    return result;
}
#endif

#if defined(OTC_CROSS_PV_SPLIT)
#define OTC_HAS_RESIDUAL 1
#endif

// One shared attention loop serves direct, precise-cross, and split partial
// entries.  In split mode the output is numerator/max/denominator scratch;
// otherwise it is the existing raw-BF16 output ABI.  Merge has no Q/K/V
// inputs, so leave this helper out of that translation unit entirely; the
// custom-layer JIT only defines metadata macros for actual ports.
#if !defined(OTC_SPLIT_MERGE)
static inline void otc_run_attention(
    __global const ushort *q, __global const ushort *k,
    __global const ushort *v, __global const int *blocks,
    __global void *result, uint head, uint window, uint first_query,
    uint begin, uint end, bool canonical_kv, uint key_windows,
    size_t qbase, size_t target, size_t selection, uint lane
#if OTC_SLM_REPEAT8_ACTIVE
    , __local uint *k_cache, __local uint *v_cache,
    __local const uint *q_cache
#endif
    ) {
#if OTC_SLM_REPEAT8_ACTIVE
    // Eight int8 tiles occupy 512 dwords per subgroup; the 512-dword stride
    // leaves the cache SG-private and keeps the block-read/write offsets equal.
#else
    otc_a_t query[8];
#endif
    otc_f_t accumulator[OTC_OUT_TILES];
    const uint krow_pitch = canonical_kv ? INPUT1_PITCHES[1] : INPUT1_PITCHES[2];
    const uint vrow_pitch = canonical_kv ? INPUT2_PITCHES[1] : INPUT2_PITCHES[2];
#if !OTC_SLM_REPEAT8_ACTIVE
    for (uint tile = 0; tile < 8; ++tile) {
        query[tile] = otc_load_query(q, qbase, tile, INPUT0_PITCHES[2], lane);
    }
#endif
    for (uint tile = 0; tile < OTC_OUT_TILES; ++tile)
        accumulator[tile] = (otc_f_t)(0);
    otc_f_t maximum = (otc_f_t)(-INFINITY);
    otc_f_t denominator = (otc_f_t)(0);
    for (uint slot = begin; slot < end; ++slot) {
        const int block = blocks[selection + slot * INPUT3_PITCHES[3]];
        if (block < 0 || (uint)block >= key_windows)
            continue;
        const size_t kbase = INPUT1_OFFSET + (canonical_kv
            ? (size_t)block * INPUT1_PITCHES[0] + head * INPUT1_PITCHES[2]
            : head * INPUT1_PITCHES[0] + (size_t)block * INPUT1_PITCHES[1]);
        const size_t vbase = INPUT2_OFFSET + (canonical_kv
            ? (size_t)block * INPUT2_PITCHES[0] + head * INPUT2_PITCHES[2]
            : head * INPUT2_PITCHES[0] + (size_t)block * INPUT2_PITCHES[1]);
#if OTC_SLM_REPEAT8_ACTIVE
        const size_t k_rel = kbase - INPUT1_OFFSET, v_rel = vbase - INPUT2_OFFSET;
        const size_t packed_k = INPUT1_OFFSET + (((k_rel % INPUT1_PITCHES[0]) / INPUT1_PITCHES[2]) * INPUT1_DIMS[0] + k_rel / INPUT1_PITCHES[0]) * 16384;
        const size_t packed_v = INPUT2_OFFSET + (((v_rel % INPUT2_PITCHES[0]) / INPUT2_PITCHES[2]) * INPUT2_DIMS[0] + v_rel / INPUT2_PITCHES[0]) * 16384;
#endif
        for (uint start = 0; start < 128; start += 32) {
#if OTC_SLM_REPEAT8_ACTIVE
            const uint sg = get_sub_group_id();
            #pragma unroll
            for (uint i = 0; i < 4; ++i) {
                const uint chunk = sg + i * 8;
                const size_t k_at = packed_k + ((start + (chunk / 8) * 8) / 8) * 1024 + (chunk % 8) * 128;
                intel_sub_group_block_write8(k_cache + chunk * 64, intel_sub_group_block_read8((__global const uint *)(k + k_at)));
                const size_t v_at = packed_v + ((start + (chunk / 16) * 16) / 16) * 2048 + (chunk % 16) * 128;
                intel_sub_group_block_write8(v_cache + chunk * 64, intel_sub_group_block_read8((__global const uint *)(v + v_at)));
            }
            barrier(CLK_LOCAL_MEM_FENCE);
#endif
            otc_f_t logits[OTC_KEY_GROUPS];
            for (uint group = 0; group < OTC_KEY_GROUPS; ++group) logits[group] = (otc_f_t)(0);
            for (uint depth = 0; depth < 8; ++depth) {
#if OTC_SLM_REPEAT8_ACTIVE
                const otc_a_t query_tile = as_int8(intel_sub_group_block_read8(q_cache + sg * 512 + depth * 64));
                for (uint group = 0; group < OTC_KEY_GROUPS; group += 2) {
                    const otc_b_t key0 = otc_load_key(k, kbase, start, group, depth, krow_pitch, lane, k_cache);
                    const otc_b_t key1 = otc_load_key(k, kbase, start, group + 1, depth, krow_pitch, lane, k_cache);
                    logits[group] = intel_sub_group_bf16_bf16_matrix_mad_k16(query_tile, key0, logits[group]);
                    logits[group + 1] = intel_sub_group_bf16_bf16_matrix_mad_k16(query_tile, key1, logits[group + 1]);
                }
#else
                for (uint group = 0; group < OTC_KEY_GROUPS; ++group)
                    logits[group] = intel_sub_group_bf16_bf16_matrix_mad_k16(
                        query[depth], otc_load_key(k, kbase, start, group, depth,
                                                   krow_pitch, lane
#if OTC_SLM_REPEAT8_ACTIVE
                                                   , k_cache
#endif
                                                   ), logits[group]);
#endif
            }
            for (uint group = 0; group < OTC_KEY_GROUPS; ++group)
                logits[group] *= 0.08838834764831844f;

            otc_a_t probability[2];
#if defined(OTC_HAS_RESIDUAL)
            otc_a_t residual_probability[2];
#endif
            otc_f_t correction = (otc_f_t)(0);
#if defined(OTC_A770_SG8)
            for (uint row = 0; row < OTC_ROWS; ++row) {
                float local_max = -INFINITY;
                for (uint group = 0; group < OTC_KEY_GROUPS; ++group)
                    local_max = fmax(local_max, logits[group][row]);
                local_max = sub_group_reduce_max(local_max);
                const float updated = fmax(maximum[row], local_max);
                correction[row] = exp(maximum[row] - updated);
                for (uint group = 0; group < OTC_KEY_GROUPS; ++group)
                    logits[group][row] = exp(logits[group][row] - updated);
                float added = 0.0f;
                for (uint group = 0; group < OTC_KEY_GROUPS; ++group)
                    added += logits[group][row];
                denominator[row] = denominator[row] * correction[row]
                    + sub_group_reduce_add(added);
                maximum[row] = updated;
            }
            probability[0] = otc_pack_probability(logits[0], logits[1], lane);
            probability[1] = otc_pack_probability(logits[2], logits[3], lane);
#if defined(OTC_HAS_RESIDUAL)
            otc_f_t residual[OTC_KEY_GROUPS];
            for (uint group = 0; group < OTC_KEY_GROUPS; ++group)
                for (uint row = 0; row < OTC_ROWS; ++row) {
                    const uint bits = (uint)intel_convert_bfloat16_as_ushort(
                        logits[group][row]);
                    residual[group][row] = logits[group][row]
                        - as_float(bits << 16);
                }
            residual_probability[0] = otc_pack_probability(residual[0], residual[1], lane);
            residual_probability[1] = otc_pack_probability(residual[2], residual[3], lane);
#endif
#else
            for (uint row = 0; row < OTC_ROWS; ++row) {
                const float local_max = sub_group_reduce_max(
                    fmax(logits[0][row], logits[1][row]));
                const float updated = fmax(maximum[row], local_max);
                correction[row] = exp(maximum[row] - updated);
                const float p0 = exp(logits[0][row] - updated);
                const float p1 = exp(logits[1][row] - updated);
                denominator[row] = denominator[row] * correction[row]
                    + sub_group_reduce_add(p0 + p1);
                maximum[row] = updated;
                probability[0][row] = as_short(
                    intel_convert_bfloat16_as_ushort(p0));
                probability[1][row] = as_short(
                    intel_convert_bfloat16_as_ushort(p1));
#if defined(OTC_HAS_RESIDUAL)
                const ushort b0 = intel_convert_bfloat16_as_ushort(p0);
                const ushort b1 = intel_convert_bfloat16_as_ushort(p1);
                residual_probability[0][row] = as_short(
                    intel_convert_bfloat16_as_ushort(
                        p0 - as_float((uint)b0 << 16)));
                residual_probability[1][row] = as_short(
                    intel_convert_bfloat16_as_ushort(
                        p1 - as_float((uint)b1 << 16)));
#endif
            }
#endif

            for (uint depth = 0; depth < OTC_OUT_TILES; ++depth) {
                otc_f_t updated = accumulator[depth] * correction;
                const otc_b_t value0 = otc_load_value(
                    v, vbase, start, 0, depth, vrow_pitch, lane
#if OTC_SLM_REPEAT8_ACTIVE
                    , v_cache
#endif
                    );
                const otc_b_t value1 = otc_load_value(
                    v, vbase, start, 1, depth, vrow_pitch, lane
#if OTC_SLM_REPEAT8_ACTIVE
                    , v_cache
#endif
                    );
                updated = intel_sub_group_bf16_bf16_matrix_mad_k16(
                    probability[0], value0, updated);
                updated = intel_sub_group_bf16_bf16_matrix_mad_k16(
                    probability[1], value1, updated);
#if defined(OTC_HAS_RESIDUAL)
                updated = intel_sub_group_bf16_bf16_matrix_mad_k16(
                    residual_probability[0], value0, updated);
                updated = intel_sub_group_bf16_bf16_matrix_mad_k16(
                    residual_probability[1], value1, updated);
#endif
                accumulator[depth] = updated;
            }
#if OTC_SLM_REPEAT8_ACTIVE
            barrier(CLK_LOCAL_MEM_FENCE);
#endif
        }
    }

#if defined(OTC_SPLIT_PARTIAL)
    __global float *partial = (__global float *)result;
    for (uint depth = 0; depth < OTC_OUT_TILES; ++depth)
        for (uint row = 0; row < OTC_ROWS; ++row)
            partial[target + row * OUTPUT0_PITCHES[2] +
                (depth * OTC_GROUP_SIZE + lane) * OUTPUT0_PITCHES[3]] =
                accumulator[depth][row];
    if (lane == 0)
        for (uint row = 0; row < OTC_ROWS; ++row) {
            partial[target + row * OUTPUT0_PITCHES[2] + 128 * OUTPUT0_PITCHES[3]] = maximum[row];
            partial[target + row * OUTPUT0_PITCHES[2] + 129 * OUTPUT0_PITCHES[3]] = denominator[row];
        }
#else
    __global ushort *output = (__global ushort *)result;
#if defined(OTC_A770_SG8)
    for (uint depth = 0; depth < OTC_OUT_TILES; ++depth)
        for (uint row = 0; row < OTC_ROWS; ++row)
            output[target + row * OUTPUT0_PITCHES[2] +
                (depth * OTC_GROUP_SIZE + lane) * OUTPUT0_PITCHES[3]] =
                denominator[row] == 0.0f ? (ushort)0 :
                    intel_convert_bfloat16_as_ushort(
                        accumulator[depth][row] / denominator[row]);
#else
    for (uint depth = 0; depth < OTC_OUT_TILES; ++depth) {
        ushort8 pixels;
        for (uint row = 0; row < OTC_ROWS; ++row)
            pixels[row] = denominator[row] == 0.0f ? (ushort)0 :
                intel_convert_bfloat16_as_ushort(
                    accumulator[depth][row] / denominator[row]);
        intel_sub_group_2d_block_write_16b_8r16x1c(
            (__global void *)(output + target), 256, 8, 256,
            (int2)(depth * 16, 0), (__private ushort *)&pixels);
    }
#endif
#endif
}
#endif

#if defined(OTC_SPLIT_PARTIAL)
__attribute__((intel_reqd_sub_group_size(OTC_GROUP_SIZE)))
#if OTC_SLM_REPEAT8_ACTIVE
__attribute__((reqd_work_group_size(64, 1, 1)))
#else
__attribute__((reqd_work_group_size(16, 1, 1)))
#endif
__kernel void otc_plus_split_key_partial(const __global ushort *q,
                                          const __global ushort *k,
                                          const __global ushort *v,
                                          const __global int *blocks,
                                          __global float *partial) {
    const uint lane = get_sub_group_local_id();
#if OTC_SLM_REPEAT8_ACTIVE
    __local uint k_cache[2048] __attribute__((aligned(64)));
    __local uint v_cache[2048] __attribute__((aligned(64)));
    __local uint q_cache[4096] __attribute__((aligned(64)));
#endif
#if defined(OTC_A770_SG8)
    if (!OTC_PACKED_KV && get_sub_group_id() != 0) return;
#endif
    const uint q_heads = (uint)INPUT0_DIMS[0];
    const uint out_head = get_group_id(2);
    if (q_heads == 0 || out_head >= OTC_SPLIT_KEY * q_heads)
        return;
    const uint split = out_head / q_heads;
    const uint head = out_head % q_heads;
#if OTC_SLM_REPEAT8_ACTIVE
    const uint window = get_group_id(1) >> 1;
    const uint first_query = ((get_group_id(1) & 1) << 6) + get_sub_group_id() * 8;
#else
    const uint window = get_group_id(1) / 16;
    const uint first_query = (get_group_id(1) % 16) * 8
#if defined(OTC_A770_SG8) && OTC_PACKED_KV
        + get_sub_group_id() * 4
#endif
        ;
#endif
    const bool canonical_kv = INPUT1_DIMS[2] == INPUT0_DIMS[0];
    const uint key_windows = canonical_kv ? INPUT1_DIMS[0] : INPUT1_DIMS[1];
    const bool meta_ok = q_heads <= 12 && INPUT0_DIMS[2] == 128 &&
        INPUT0_DIMS[3] == 128 && INPUT1_DIMS[3] == 128 &&
        INPUT2_DIMS[3] == 128 && INPUT3_DIMS[0] == q_heads &&
        INPUT3_DIMS[1] == INPUT0_DIMS[1] && INPUT3_DIMS[2] == 1 &&
        INPUT3_PITCHES[3] == 1 && INPUT3_PITCHES[2] == INPUT3_DIMS[3] &&
        INPUT3_PITCHES[1] == INPUT3_DIMS[3] &&
        INPUT3_PITCHES[0] == INPUT3_DIMS[1] * INPUT3_DIMS[3] &&
        OUTPUT0_DIMS[0] == OTC_SPLIT_KEY * q_heads &&
        OUTPUT0_DIMS[1] == INPUT0_DIMS[1] && OUTPUT0_DIMS[2] == 128 &&
        OUTPUT0_DIMS[3] == 130 && INPUT0_PITCHES[3] == 1 &&
        INPUT0_PITCHES[2] == 128 && OUTPUT0_PITCHES[3] == 1 &&
        OUTPUT0_PITCHES[2] == 130
#if OTC_SLM_REPEAT8_ACTIVE
        && canonical_kv && INPUT2_DIMS[2] == q_heads &&
        INPUT1_DIMS[0] == INPUT2_DIMS[0] && INPUT1_DIMS[0] > 0 &&
        INPUT1_DIMS[1] == 128 && INPUT2_DIMS[1] == 128 &&
        INPUT1_PITCHES[0] == 128 * q_heads * 128 &&
        INPUT2_PITCHES[0] == 128 * q_heads * 128 &&
        INPUT1_PITCHES[1] == q_heads * 128 &&
        INPUT2_PITCHES[1] == q_heads * 128
#endif
        ;
    const size_t qbase = INPUT0_OFFSET + head * INPUT0_PITCHES[0] +
        window * INPUT0_PITCHES[1] + first_query * INPUT0_PITCHES[2];
    const size_t target = OUTPUT0_OFFSET + out_head * OUTPUT0_PITCHES[0] +
        window * OUTPUT0_PITCHES[1] + first_query * OUTPUT0_PITCHES[2];
    const size_t selection = INPUT3_OFFSET + head * INPUT3_PITCHES[0] +
        window * INPUT3_PITCHES[1];
    if (!meta_ok || (((ulong)(q + qbase) | (ulong)(k + INPUT1_OFFSET) |
          (ulong)(v + INPUT2_OFFSET) |
          (ulong)(partial + target
#if defined(OTC_A770_SG8) && OTC_PACKED_KV
              - get_sub_group_id() * OTC_ROWS * OUTPUT0_PITCHES[2]
#endif
          )) & 63) != 0 ||
        ((ulong)(blocks + selection) & 3) != 0 || INPUT1_PITCHES[3] != 1 ||
        INPUT2_PITCHES[3] != 1 || INPUT1_PITCHES[2] != 128 ||
        INPUT2_PITCHES[2] != 128 || (canonical_kv &&
        (INPUT1_PITCHES[1] != INPUT0_DIMS[0] * 128 ||
         INPUT2_PITCHES[1] != INPUT0_DIMS[0] * 128)))
        return;
    uint valid_slots = 0;
#ifdef OTC_BINARY_PREFIX
    uint prefix_end = INPUT3_DIMS[3];
    while (valid_slots < prefix_end) {
        const uint middle = valid_slots + ((prefix_end - valid_slots) >> 1);
        if (blocks[selection + middle * INPUT3_PITCHES[3]] >= 0)
            valid_slots = middle + 1;
        else
            prefix_end = middle;
    }
#else
    while (valid_slots < INPUT3_DIMS[3] &&
           blocks[selection + valid_slots * INPUT3_PITCHES[3]] >= 0)
        ++valid_slots;
#endif
#if OTC_SLM_REPEAT8_ACTIVE
    // The first K/V refill barrier in otc_run_attention publishes these
    // subgroup-owned query tiles before any DPAS reads them.
    #pragma unroll 1
    for (uint tile = 0; tile < 8; ++tile) {
        const otc_a_t query_tile =
            otc_load_query(q, qbase, tile, INPUT0_PITCHES[2], lane);
        intel_sub_group_block_write8(
            q_cache + get_sub_group_id() * 512 + tile * 64,
            as_uint8(query_tile));
    }
#endif
    otc_run_attention(q, k, v, blocks, partial, head, window, first_query,
                      (valid_slots * split) / OTC_SPLIT_KEY,
                      (valid_slots * (split + 1)) / OTC_SPLIT_KEY,
                      canonical_kv, key_windows, qbase, target, selection, lane
#if OTC_SLM_REPEAT8_ACTIVE
                      , k_cache, v_cache, q_cache
#endif
                      );
}

#elif defined(OTC_SPLIT_MERGE)
__attribute__((intel_reqd_sub_group_size(OTC_GROUP_SIZE)))
#if defined(OTC_A770_SG8) && defined(OTC_MERGE_WG64)
__attribute__((reqd_work_group_size(64, 1, 1)))
#else
__attribute__((reqd_work_group_size(16, 1, 1)))
#endif
__kernel void otc_plus_split_key_merge(const __global float *partial,
                                        __global ushort *output) {
    const uint lane = get_sub_group_local_id();
    const uint heads = (uint)OUTPUT0_DIMS[0];
    const uint head = get_group_id(2);
#if defined(OTC_A770_SG8) && defined(OTC_MERGE_WG64)
    const uint window = get_group_id(1) >> 2;
    const uint first_query = ((get_group_id(1) & 3) << 5) + get_sub_group_id() * 4;
#elif defined(OTC_A770_SG8)
    const uint window = get_group_id(1) / 16;
    const uint first_query = (get_group_id(1) % 16) * 8 + get_sub_group_id() * 4;
#else
    const uint window = get_group_id(1) / 16;
    const uint first_query = (get_group_id(1) % 16) * 8;
#endif
    const bool meta_ok = heads >= 1 && heads <= 12 && OUTPUT0_DIMS[2] == 128 &&
        OUTPUT0_DIMS[3] == 128 && INPUT0_DIMS[0] == OTC_SPLIT_KEY * heads &&
        INPUT0_DIMS[1] == OUTPUT0_DIMS[1] && INPUT0_DIMS[2] == 128 &&
        INPUT0_DIMS[3] == 130 && OUTPUT0_PITCHES[3] == 1 &&
        OUTPUT0_PITCHES[2] == 128 && INPUT0_PITCHES[3] == 1 &&
        INPUT0_PITCHES[2] == 130 && head < heads;
    const size_t target = OUTPUT0_OFFSET + head * OUTPUT0_PITCHES[0] +
        window * OUTPUT0_PITCHES[1] + first_query * OUTPUT0_PITCHES[2];
    if (!meta_ok || (((ulong)(partial + INPUT0_OFFSET + window * INPUT0_PITCHES[1] +
          (first_query - get_sub_group_id() * OTC_ROWS) * INPUT0_PITCHES[2]) |
          (ulong)(output + target)) & 63) != 0)
        return;
    float global_max[OTC_ROWS];
    float weights[OTC_ROWS][OTC_SPLIT_KEY];
    float inv_den[OTC_ROWS];
    for (uint row = 0; row < OTC_ROWS; ++row) {
        float best = -INFINITY;
        float local_maxes[OTC_SPLIT_KEY];
        float local_dens[OTC_SPLIT_KEY];
        for (uint split = 0; split < OTC_SPLIT_KEY; ++split) {
            const uint out_head = split * heads + head;
            const size_t at = INPUT0_OFFSET + out_head * INPUT0_PITCHES[0] +
                window * INPUT0_PITCHES[1] + (first_query + row) * INPUT0_PITCHES[2];
            local_maxes[split] = partial[at + 128 * INPUT0_PITCHES[3]];
            local_dens[split] = partial[at + 129 * INPUT0_PITCHES[3]];
            best = fmax(best, local_maxes[split]);
        }
        global_max[row] = best;
        float denominator = 0.0f;
        for (uint split = 0; split < OTC_SPLIT_KEY; ++split) {
            float w = 0.0f;
            if (best != -INFINITY && local_dens[split] > 0.0f) {
                w = exp(local_maxes[split] - best);
                denominator += w * local_dens[split];
            }
            weights[row][split] = w;
        }
        inv_den[row] = denominator > 0.0f ? (1.0f / denominator) : 0.0f;
    }
    for (uint depth = 0; depth < OTC_OUT_TILES; ++depth) {
#if !defined(OTC_A770_SG8)
        ushort8 pixels;
#endif
        for (uint row = 0; row < OTC_ROWS; ++row) {
            float numerator = 0.0f;
            const float scale = inv_den[row];
            if (scale > 0.0f)
                for (uint split = 0; split < OTC_SPLIT_KEY; ++split) {
                    const float w = weights[row][split];
                    if (w > 0.0f) {
                        const uint out_head = split * heads + head;
                        const size_t at = INPUT0_OFFSET + out_head * INPUT0_PITCHES[0] +
                            window * INPUT0_PITCHES[1] + (first_query + row) * INPUT0_PITCHES[2];
                        numerator += w * partial[at +
                            (depth * OTC_GROUP_SIZE + lane) * INPUT0_PITCHES[3]];
                    }
                }
            const ushort pixel = scale > 0.0f
                ? intel_convert_bfloat16_as_ushort(numerator * scale)
                : (ushort)0;
#if defined(OTC_A770_SG8)
            output[target + row * OUTPUT0_PITCHES[2] +
                   (depth * OTC_GROUP_SIZE + lane) * OUTPUT0_PITCHES[3]] = pixel;
#else
            pixels[row] = pixel;
#endif
        }
#if !defined(OTC_A770_SG8)
        intel_sub_group_2d_block_write_16b_8r16x1c(
            (__global void *)(output + target), 256, 8, 256,
            (int2)(depth * 16, 0), (__private ushort *)&pixels);
#endif
    }
}

#else
// Direct sparse entry.  OTC_CROSS_PV_SPLIT keeps the old precise-cross name
// and only changes the residual BF16 numerator accumulation in the shared
// loop.  No arithmetic-ordering claim is made for the SG8 fallback: its
// eight-lane reduction and packed probability shuffles are intentionally a
// different DPAS decomposition from the qualified SIMD16 path.
#if defined(OTC_CROSS_PV_SPLIT)
#define OTC_DIRECT_NAME otc_cross_precise_xmx
#else
#define OTC_DIRECT_NAME otc_plus_sparse_xmx
#endif
__attribute__((intel_reqd_sub_group_size(OTC_GROUP_SIZE)))
__attribute__((reqd_work_group_size(16, 1, 1)))
__kernel void OTC_DIRECT_NAME(const __global ushort *q,
                              const __global ushort *k,
                              const __global ushort *v,
                              const __global int *blocks,
                              __global ushort *output) {
    const uint lane = get_sub_group_local_id();
    const uint head = get_group_id(2);
    const uint window = get_group_id(1) / 16;
    const uint first_query = (get_group_id(1) % 16) * 8
#if defined(OTC_A770_SG8)
        + get_sub_group_id() * 4
#endif
        ;
    const bool canonical_kv = INPUT1_DIMS[2] == INPUT0_DIMS[0];
    const uint key_windows = canonical_kv ? INPUT1_DIMS[0] : INPUT1_DIMS[1];
    const size_t qbase = INPUT0_OFFSET + head * INPUT0_PITCHES[0] +
        window * INPUT0_PITCHES[1] + first_query * INPUT0_PITCHES[2];
    const size_t target = OUTPUT0_OFFSET + head * OUTPUT0_PITCHES[0] +
        window * OUTPUT0_PITCHES[1] + first_query * OUTPUT0_PITCHES[2];
    const size_t selection = INPUT3_OFFSET + head * INPUT3_PITCHES[0] +
        window * INPUT3_PITCHES[1];
    const bool meta_ok = INPUT0_DIMS[2] == 128 && INPUT0_DIMS[3] == 128 &&
        INPUT1_DIMS[3] == 128 && INPUT2_DIMS[3] == 128 &&
        INPUT0_PITCHES[2] == 128 && INPUT1_PITCHES[2] == 128 &&
        INPUT2_PITCHES[2] == 128 && OUTPUT0_PITCHES[2] == 128 &&
        INPUT0_PITCHES[3] == 1 && INPUT1_PITCHES[3] == 1 &&
        INPUT2_PITCHES[3] == 1 && OUTPUT0_PITCHES[3] == 1 &&
        (!canonical_kv || (INPUT1_PITCHES[1] == INPUT0_DIMS[0] * 128 &&
                           INPUT2_PITCHES[1] == INPUT0_DIMS[0] * 128))
#if OTC_PACKED_KV && defined(OTC_CROSS_PV_SPLIT)
        && INPUT0_DIMS[0] == 12 && INPUT1_DIMS[0] == 4 && INPUT2_DIMS[0] == 4
        && INPUT1_DIMS[1] == 128 && INPUT2_DIMS[1] == 128
        && INPUT1_DIMS[2] == 12 && INPUT2_DIMS[2] == 12
        && INPUT1_PITCHES[0] == 196608 && INPUT2_PITCHES[0] == 196608
        && ((ulong)(blocks + selection) & 3) == 0
#endif
        ;
    if (!meta_ok || (((ulong)(q + qbase) | (ulong)(k + INPUT1_OFFSET) |
          (ulong)(v + INPUT2_OFFSET) | (ulong)(output + target)) & 63) != 0) {
#if defined(OTC_A770_SG8)
        for (uint row = 0; row < OTC_ROWS; ++row)
            for (uint depth = 0; depth < OTC_OUT_TILES; ++depth)
                output[target + row * OUTPUT0_PITCHES[2] +
                       (depth * OTC_GROUP_SIZE + lane) * OUTPUT0_PITCHES[3]] = 0;
#else
        for (uint row = 0; row < OTC_ROWS; ++row)
            for (uint depth = 0; depth < OTC_OUT_TILES; ++depth)
                output[target + row * OUTPUT0_PITCHES[2] +
                       (depth * 16 + lane) * OUTPUT0_PITCHES[3]] = 0;
#endif
        return;
    }
    otc_run_attention(q, k, v, blocks, output, head, window, first_query, 0,
                      INPUT3_DIMS[3], canonical_kv, key_windows, qbase, target,
                      selection, lane);
}
#endif
#endif // !defined(OTC_PACK_KV)

#if defined(OTC_PACK_KV)
#ifndef OTC_PACK_IS_VALUE
#define OTC_PACK_IS_VALUE 0
#endif

__attribute__((intel_reqd_sub_group_size(8)))
__attribute__((reqd_work_group_size(64, 1, 1)))
__kernel void otc_pack_kv(const __global ushort *src, const __global int *live, __global ushort *dst) {
    const uint cap = (uint)INPUT0_DIMS[0], block = get_group_id(2), hy = get_group_id(1);
    const uint head = hy >> 4, sg = get_sub_group_id(), lane = get_sub_group_local_id();
    const bool meta_ok = cap >= 1 && cap <= 2550 && INPUT0_DIMS[1] == 128 && INPUT0_DIMS[2] == 12 &&
        INPUT0_DIMS[3] == 128 && OUTPUT0_DIMS[0] == cap && OUTPUT0_DIMS[1] == 128 && OUTPUT0_DIMS[2] == 12 &&
        OUTPUT0_DIMS[3] == 128 && INPUT0_PITCHES[3] == 1 && OUTPUT0_PITCHES[3] == 1 &&
        (((ulong)(src + INPUT0_OFFSET) | (ulong)(dst + OUTPUT0_OFFSET)) & 15) == 0;
    const int limit = live[INPUT1_OFFSET];
    if (!meta_ok || limit <= 0 || block >= (uint)limit || block >= cap || head >= 12) return;
    const size_t p0 = INPUT0_PITCHES[0], p1 = INPUT0_PITCHES[1], p2 = INPUT0_PITCHES[2];
#if OTC_PACK_IS_VALUE == 0
    __local uint transpose_buf[8 * 72];
    __local uint *my_buf = transpose_buf + sg * 72;
    const uint start_g = hy & 15, tile = sg;
    const size_t src_base = INPUT0_OFFSET + (size_t)block * p0 + (size_t)(start_g * 8) * p1 + (size_t)head * p2 + (size_t)(tile * 16);
    #pragma unroll
    for (uint s = 0; s < 8; ++s)
        my_buf[s * 9 + lane] = intel_sub_group_block_read((__global const uint *)(src + src_base + (size_t)s * p1));
    sub_group_barrier(CLK_LOCAL_MEM_FENCE);
    const uint8 r = (uint8)(my_buf[lane * 9 + 0], my_buf[lane * 9 + 1], my_buf[lane * 9 + 2], my_buf[lane * 9 + 3],
                            my_buf[lane * 9 + 4], my_buf[lane * 9 + 5], my_buf[lane * 9 + 6], my_buf[lane * 9 + 7]);
    const size_t dst_at = OUTPUT0_OFFSET + ((size_t)head * cap + block) * 16384 + (size_t)start_g * 1024 + (size_t)tile * 128;
    intel_sub_group_block_write8((__global uint *)(dst + dst_at), r);
#else
    const uint half_sg = hy & 15, start_g = half_sg >> 1, tile = ((half_sg & 1) << 3) + sg;
    const size_t src_base = INPUT0_OFFSET + (size_t)block * p0 + (size_t)(start_g * 16) * p1 + (size_t)head * p2 + (size_t)(tile * 8);
    #define OTC_VP(i) ((uint)src[src_base + (size_t)(2 * (i)) * p1 + lane] | ((uint)src[src_base + (size_t)(2 * (i) + 1) * p1 + lane] << 16))
    const uint8 r = (uint8)(OTC_VP(0), OTC_VP(1), OTC_VP(2), OTC_VP(3), OTC_VP(4), OTC_VP(5), OTC_VP(6), OTC_VP(7));
    #undef OTC_VP
    const size_t dst_at = OUTPUT0_OFFSET + ((size_t)head * cap + block) * 16384 + (size_t)start_g * 2048 + (size_t)tile * 128;
    intel_sub_group_block_write8((__global uint *)(dst + dst_at), r);
#endif
}
#endif
