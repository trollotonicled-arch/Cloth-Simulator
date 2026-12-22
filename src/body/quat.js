// Quaternions [x, y, z, w] and small vector helpers for the body code.
export const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
export const qinv = (q) => [-q[0], -q[1], -q[2], q[3]];
export const qnorm = (q) => { const l = 1 / Math.hypot(q[0], q[1], q[2], q[3]); return [q[0] * l, q[1] * l, q[2] * l, q[3] * l]; };
export const qaxis = (a, t) => { const l = Math.hypot(a[0], a[1], a[2]) || 1, s = Math.sin(t / 2) / l; return [a[0] * s, a[1] * s, a[2] * s, Math.cos(t / 2)]; };
export const qrot = (q, v) => { const [x, y, z, w] = q, a = 2 * (y * v[2] - z * v[1]), b = 2 * (z * v[0] - x * v[2]), c = 2 * (x * v[1] - y * v[0]); return [v[0] + w * a + y * c - z * b, v[1] + w * b + z * a - x * c, v[2] + w * c + x * b - y * a]; };
export const qslerp = (a, b, t) => { let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]; const s = d < 0 ? -1 : 1; d *= s; let u = 1 - t, v = t * s; if (d < 0.9995) { const o = Math.acos(d), i = 1 / Math.sin(o); u = Math.sin((1 - t) * o) * i; v = Math.sin(t * o) * i * s; } return qnorm([a[0] * u + b[0] * v, a[1] * u + b[1] * v, a[2] * u + b[2] * v, a[3] * u + b[3] * v]); };
// Rotation vector: axis times angle, the short way round.
export const qlog = (q) => { const s = q[3] < 0 ? -1 : 1, l = Math.hypot(q[0], q[1], q[2]); if (l < 1e-9) return [2 * q[0] * s, 2 * q[1] * s, 2 * q[2] * s]; const k = (2 * Math.atan2(l, q[3] * s) / l) * s; return [q[0] * k, q[1] * k, q[2] * k]; };
export const qexp = (v) => { const t = Math.hypot(v[0], v[1], v[2]); return t < 1e-9 ? [v[0] / 2, v[1] / 2, v[2] / 2, 1] : qaxis(v, t); };
export const qfrom = (a, b) => { const c = vcross(a, b), d = vdot(a, b), l = Math.sqrt(vdot(a, a) * vdot(b, b)); if (d < -0.99999 * l) return qaxis(Math.abs(a[0]) < 0.8 * Math.sqrt(vdot(a, a)) ? vcross(a, [1, 0, 0]) : vcross(a, [0, 1, 0]), Math.PI); return qnorm([c[0], c[1], c[2], l + d]); };
// Splits q into swing * twist about the unit axis a.
export const qtwist = (q, a) => { const d = q[0] * a[0] + q[1] * a[1] + q[2] * a[2], t = Math.hypot(d, q[3]) < 1e-6 ? [0, 0, 0, 1] : qnorm([a[0] * d, a[1] * d, a[2] * d, q[3]]); return [qmul(q, qinv(t)), t]; };
export const qpart = (q, t) => { const v = qlog(q); return qexp([v[0] * t, v[1] * t, v[2] * t]); };
export const vadd = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const vsub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const vmul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const vmix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const vlen = (a) => Math.hypot(a[0], a[1], a[2]);
export const vunit = (a) => vmul(a, 1 / (vlen(a) || 1));
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// Turn by `a` around a unit axis.
export const axis = (x, y, z, a) => { const s = Math.sin(a / 2); return [x * s, y * s, z * s, Math.cos(a / 2)]; };
