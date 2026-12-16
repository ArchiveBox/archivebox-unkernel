// SPDX-License-Identifier: GPL-3.0-or-later
  // iOS's compositor and audio mixer load half-precision constants even
  // on CPUs without FEAT_FP16. Expand the ARM FMOV immediate into binary16.
  if ((insn & 0xffe01fe0u) == 0x1ee01000u) {
    auto* fp = fp_context(m);
    if (!fp) return false;
    unsigned imm = (insn >> 13) & 255;
    fp->vregs[insn & 31] = ((imm & 128) << 8) | ((imm & 64) ? 0x3000 : 0x4000) | ((imm & 63) << 6);
    m.pc += 4;
    return true;
  }
  // FCMP Hn, Hm and FCMP Hn, #0. Convert exactly to float before
  // comparing so the compiler only needs the baseline ARMv8 FP unit.
  const bool conditional = (insn & 0xffe00c10u) == 0x1ee00400u;
  const bool select_half = (insn & 0xffe00c00u) == 0x1ee00c00u;
  const bool arithmetic = (insn & 0xffe08c00u) == 0x1ee00800u;
  const bool multiply_add = (insn & 0xffc00000u) == 0x1fc00000u;
  if (arithmetic || multiply_add || conditional || select_half || (insn & 0xffe0fc17u) == 0x1ee02000u) {
    auto* fp = fp_context(m);
    if (!fp) return false;
    auto half = [&](unsigned reg) {
      __fp16 h;
      memcpy(&h, &fp->vregs[reg & 31], sizeof h);
      return static_cast<float>(h);
    };
    // The scalar form clears the high bits of the destination register.
    if (arithmetic || multiply_add) {
      float x = half(insn >> 5), y = half(insn >> 16);
      __fp16 result;
      if (multiply_add) {
        float sum = half(insn >> 10) + ((insn & 0x8000) ? -x : x) * y;
        result = insn & (1u << 21) ? -sum : sum;
      } else switch ((insn >> 12) & 7) {
        case 0: result = x * y; break;
        case 1: result = x / y; break;
        case 2: result = x + y; break;
        case 3: result = x - y; break;
        case 4: result = x > y ? x : y; break;
        case 5: result = x < y ? x : y; break;
        case 6: result = x > y || __builtin_isnan(y) ? x : y; break;
        default: result = x < y || __builtin_isnan(y) ? x : y;
      }
      fp->vregs[insn & 31] = std::bit_cast<uint16_t>(result);
      m.pc += 4;
      return true;
    }
    // IconServices chains color component comparisons with FCCMP. If
    // the condition fails, ARM takes NZCV from the low four bits.
    if (conditional || select_half) {
      const unsigned old = m.pstate >> 28, cond = (insn >> 12) & 15;
      const bool n = old & 8, z = old & 4, c = old & 2, v = old & 1;
      const bool test[] = {z, c, n, v, c && !z, n == v, n == v && !z, true};
      const bool pass = cond >= 14 || test[cond >> 1] != bool(cond & 1);
      if (select_half) {
        fp->vregs[insn & 31] = fp->vregs[(insn >> (pass ? 5 : 16)) & 31] & 0xffff;
        m.pc += 4;
        return true;
      }
      if (!pass) {
        m.pstate = (m.pstate & ~0xf0000000ul) | ((insn & 15ul) << 28);
        m.pc += 4;
        return true;
      }
    }
    float a = half(insn >> 5), b = !conditional && (insn & 8) ? 0 : half(insn >> 16);
    unsigned long flags = a == b ? 6 : a < b ? 8 : a > b ? 2 : 3;
    m.pstate = (m.pstate & ~0xf0000000ul) | (flags << 28);
    m.pc += 4;
    return true;
  }
  // FMOV between a half and a general register copies the bits as-is.
  if ((insn & 0x7ffefc00u) == 0x1ee60000u) {
    auto* fp = fp_context(m);
    if (!fp) return false;
    unsigned d = insn & 31, n = (insn >> 5) & 31;
    if (insn & (1u << 16)) fp->vregs[d] = n == 31 ? 0 : m.regs[n] & 0xffff;
    else if (d != 31) m.regs[d] = fp->vregs[n] & 0xffff;
    m.pc += 4;
    return true;
  }
  // IconServices also compares colors four or eight channels at a time.
  // Read both vectors before overwriting a possibly overlapping destination.
  const unsigned vecop = insn & 0xbfe0fc00u;
  const unsigned unary = insn & 0xbffffc00u;
  if (vecop == 0x2ec02400u || vecop == 0x2e402400u || vecop == 0x0e402400u ||
      unary == 0x0ef8d800 || unary == 0x0ef8e800 || unary == 0x2ef8d800 ||
      unary == 0x0ef8c800 || unary == 0x2ef8c800) {
    auto* fp = fp_context(m);
    if (!fp) return false;
    __fp16 a[8], b[8];
    uint16_t lanes[8] = {};
    memcpy(a, &fp->vregs[(insn >> 5) & 31], sizeof a);
    memcpy(b, &fp->vregs[(insn >> 16) & 31], sizeof b);
    for (int i = 0; i < ((insn & (1u << 30)) ? 8 : 4); ++i) {
      bool match;
      switch (unary) {
        case 0x0ef8d800: match = a[i] == 0; break;
        case 0x0ef8e800: match = a[i] < 0; break;
        case 0x2ef8d800: match = a[i] <= 0; break;
        case 0x0ef8c800: match = a[i] > 0; break;
        case 0x2ef8c800: match = a[i] >= 0; break;
        default: match = vecop == 0x2ec02400u ? a[i] > b[i] : vecop == 0x2e402400u ? a[i] >= b[i] : a[i] == b[i];
      }
      lanes[i] = match ? 0xffff : 0;
    }
    memcpy(&fp->vregs[insn & 31], lanes, sizeof lanes);
    m.pc += 4;
    return true;
  }
  // macOS opendirectoryd uses UDOT. Each accumulator gets the dot
  // product of its own group of four bytes, with 32-bit wraparound.
  if ((insn & 0x9fe0fc00u) == 0x0e809400u) {
    auto* fp = fp_context(m);
    if (!fp) return false;
    uint8_t a[16], b[16];
    uint32_t sum[4] = {};
    memcpy(a, &fp->vregs[(insn >> 5) & 31], sizeof a);
    memcpy(b, &fp->vregs[(insn >> 16) & 31], sizeof b);
    unsigned size = insn & (1u << 30) ? 16 : 8;
    memcpy(sum, &fp->vregs[insn & 31], size);
    for (unsigned i = 0; i < size; ++i) {
      sum[i / 4] += insn & (1u << 29) ? a[i] * b[i] : int8_t(a[i]) * int8_t(b[i]);
    }
    memcpy(&fp->vregs[insn & 31], sum, sizeof sum);
    m.pc += 4;
    return true;
  }
  // SpringBoard uses FNEG and IconServices mixes colors with indexed
  // FMLA. In half-width by-element instructions H:L:M select the lane,
  // leaving only four bits for the second register number.
  const bool scalar = (insn & 0xffc00000u) == 0x5f000000;
  const unsigned elem = (insn & 0xbfc0f400u) & ~(scalar ? 0x10000000u : 0u);
  const bool indexed = elem == 0x0f001000 || elem == 0x0f005000 || elem == 0x0f009000;
  if (indexed || unary == 0x2ef8f800 || unary == 0x0ef8f800 ||
      vecop == 0x0e401400 || vecop == 0x0ec01400 || vecop == 0x2e401c00 ||
      vecop == 0x0e400c00 || vecop == 0x0ec00c00 || vecop == 0x2e403c00 ||
      vecop == 0x0ec03400 || vecop == 0x0e403400 ||
      vecop == 0x0ec00400 || vecop == 0x0e400400) {
    auto* fp = fp_context(m);
    if (!fp) return false;
    __fp16 a[8], b[8], acc[8], result[8] = {};
    memcpy(a, &fp->vregs[(insn >> 5) & 31], sizeof a);
    memcpy(b, &fp->vregs[(insn >> 16) & (indexed ? 15 : 31)], sizeof b);
    memcpy(acc, &fp->vregs[insn & 31], sizeof acc);
    const unsigned lane = ((insn >> 9) & 4) | ((insn >> 20) & 3);
    const int count = scalar ? 1 : (insn & (1u << 30)) ? 8 : 4;
    for (int i = 0; i < count; ++i) {
      float x = a[i], y = b[indexed ? lane : i];
      if (unary == 0x2ef8f800) result[i] = -x;
      else if (unary == 0x0ef8f800) result[i] = __builtin_fabsf(x);
      else switch (indexed ? elem : vecop) {
        case 0x0e401400: result[i] = x + y; break;
        case 0x0ec01400: result[i] = x - y; break;
        case 0x2e403c00: result[i] = x / y; break;
        case 0x0ec03400: result[i] = x < y ? x : y; break;
        case 0x0e403400: result[i] = x > y ? x : y; break;
        // FMINNM/FMAXNM select the numeric input if the other is NaN.
        case 0x0ec00400: result[i] = x < y || __builtin_isnan(y) ? x : y; break;
        case 0x0e400400: result[i] = x > y || __builtin_isnan(y) ? x : y; break;
        case 0x0f001000: case 0x0e400c00: result[i] = acc[i] + x * y; break;
        case 0x0f005000: case 0x0ec00c00: result[i] = acc[i] - x * y; break;
        default: result[i] = x * y;
      }
    }
    memcpy(&fp->vregs[insn & 31], result, sizeof result);
    m.pc += 4;
    return true;
  }
  // Convert integer pixel components to half precision and back.
  // FCVTZS/FCVTZU saturate out-of-range inputs and convert NaN to zero.
  if (unary == 0x0e79d800 || unary == 0x2e79d800 ||
      unary == 0x0ef9b800 || unary == 0x2ef9b800) {
    auto* fp = fp_context(m);
    if (!fp) return false;
    uint16_t a[8], result[8] = {};
    memcpy(a, &fp->vregs[(insn >> 5) & 31], sizeof a);
    for (int i = 0; i < ((insn & (1u << 30)) ? 8 : 4); ++i) {
      if (unary == 0x0e79d800 || unary == 0x2e79d800) {
        __fp16 value = unary == 0x0e79d800 ? int16_t(a[i]) : int(a[i]);
        result[i] = std::bit_cast<uint16_t>(value);
      } else {
        float x = std::bit_cast<__fp16>(a[i]);
        int low = unary == 0x0ef9b800 ? -32768 : 0, high = low + 65535;
        result[i] = __builtin_isnan(x) ? 0 : x < low ? low : x > high ? high : int(x);
      }
    }
    memcpy(&fp->vregs[insn & 31], result, sizeof result);
    m.pc += 4;
    return true;
  }
  // backboardd reduces a pair of color channels to one half with FADDP.
  const unsigned pair = insn & 0xfffffc00u;
  if (pair == 0x5e30d800 || pair == 0x5e30f800 || pair == 0x5eb0f800) {
    auto* fp = fp_context(m);
    if (!fp) return false;
    __fp16 lanes[2];
    memcpy(lanes, &fp->vregs[(insn >> 5) & 31], sizeof lanes);
    float a = lanes[0], b = lanes[1];
    __fp16 result = pair == 0x5e30d800 ? a + b : pair == 0x5e30f800 ?
        (a > b ? a : b) : (a < b ? a : b);
    fp->vregs[insn & 31] = std::bit_cast<uint16_t>(result);
    m.pc += 4;
    return true;
  }
