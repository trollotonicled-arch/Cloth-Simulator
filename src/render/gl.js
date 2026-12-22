// Thin WebGL2 helpers.

export function createProgram(gl, vs, fs, defines = {}, name = '') {
  const head = '#version 300 es\n' + Object.entries(defines).map(([k, v]) => `#define ${k} ${v}\n`).join('') +
    'precision highp float;\nprecision highp int;\nprecision highp sampler2D;\nprecision highp samplerCube;\nprecision highp sampler2DShadow;\n';
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, head + src); gl.compileShader(s); return s; };
  const p = gl.createProgram(), v = sh(gl.VERTEX_SHADER, vs), f = sh(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, v); gl.attachShader(p, f);
  gl.linkProgram(p);
  p.label = name; const prog = { p, name, u: null, attached: false };
  // Status is read lazily, so drivers may compile in parallel.
  prog.finish = () => {
    if (prog.u) return prog;
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = [gl.getProgramInfoLog(p), gl.getShaderInfoLog(v), gl.getShaderInfoLog(f)].filter(Boolean).join('\n');
      throw new Error(`Shader "${name}" failed:\n${log}`);
    }
    prog.u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const a = gl.getActiveUniform(p, i), key = a.name.replace(/\[0\]$/, '');
      prog.u[key] = { loc: gl.getUniformLocation(p, a.name), type: a.type, size: a.size };
    }
    return prog;
  };
  return prog;
}

// Sets every uniform in `vals` that the program actually uses.
export function setUniforms(gl, prog, vals) {
  for (const k in vals) {
    const u = prog.u[k], v = vals[k];
    if (!u || v === undefined || v === null) continue;
    const l = u.loc;
    switch (u.type) {
      case gl.FLOAT: u.size > 1 ? gl.uniform1fv(l, v) : gl.uniform1f(l, v); break;
      case gl.FLOAT_VEC2: gl.uniform2fv(l, v); break;
      case gl.FLOAT_VEC3: gl.uniform3fv(l, v); break;
      case gl.FLOAT_VEC4: gl.uniform4fv(l, v); break;
      case gl.FLOAT_MAT4: gl.uniformMatrix4fv(l, false, v); break;
      case gl.FLOAT_MAT3: gl.uniformMatrix3fv(l, false, v); break;
      default: gl.uniform1i(l, v); // ints, bools, samplers
    }
  }
}

export function texture(gl, { w, h, internal, format, type, data = null, min = gl.LINEAR, mag = gl.LINEAR, wrap = gl.CLAMP_TO_EDGE, levels = 0 }) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  if (levels) gl.texStorage2D(gl.TEXTURE_2D, levels, internal, w, h);
  else gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  return Object.assign(t, { w, h });
}

export function framebuffer(gl, colors, depth) {
  const f = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  colors.forEach((c, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, c, 0));
  if (colors.length > 1) gl.drawBuffers(colors.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
  if (!colors.length) { gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE); }
  if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
  return f;
}

export const bind = (gl, unit, target, tex, sampler = null) => {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(target, tex);
  gl.bindSampler(unit, sampler);
};

export const FULLSCREEN_VS = `
out vec2 vUv;
void main() { vUv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(vUv * 2.0 - 1.0, 0.0, 1.0); }`;
