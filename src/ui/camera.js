// Orbit camera with eased motion.
import { sub, scale, add, cross, normalize, clamp, dot } from '../math.js';

const R = Math.PI / 180;

export class OrbitCamera {
  constructor() { this.goal = { az: 0, el: 10, dist: 3, target: [0, 1, 0] }; this.now = { ...this.goal, target: [0, 1, 0] }; this.fov = 35; this.aspect = 1; this.home = null; this.moved = 0; }

  // Portrait screens need more distance to fit the same width.
  set(c, snap) {
    this.home = c;
    this.goal = { az: c.az, el: c.el, dist: c.dist * clamp(1.12 / this.aspect, 1, 1.9), target: c.target.slice() };
    if (snap) this.now = { ...this.goal, target: c.target.slice() };
    else this.goal.az = this.now.az + ((((c.az - this.now.az) % 360) + 540) % 360) - 180;
    this.moved++;
  }
  reset() { if (this.home) this.set(this.home); }

  orbit(dx, dy) { const g = this.goal; g.az -= dx * 0.32; g.el = clamp(g.el + dy * 0.28, -35, 89); }
  pan(dx, dy, h) {
    const k = (2 * this.now.dist * Math.tan((this.fov * R) / 2)) / h, [x, y] = this.axes(), t = add(this.goal.target, add(scale(x, -dx * k), scale(y, dy * k)));
    this.goal.target = [clamp(t[0], -4, 4), clamp(t[1], -0.2, 4), clamp(t[2], -4, 4)];
  }
  zoom(f) { this.goal.dist = clamp(this.goal.dist * f, 0.18, 14); }

  // Returns true while the camera is moving.
  update(dt, auto) {
    const g = this.goal, n = this.now, k = 1 - Math.exp(-dt * 14);
    if (auto) g.az += dt * 9;
    let d = 0;
    for (const a of ['az', 'el', 'dist']) { const e = g[a] - n[a]; d = Math.max(d, Math.abs(e) / (a === 'dist' ? n.dist * 0.02 : 1)); n[a] += e * k; }
    for (let a = 0; a < 3; a++) { const e = g.target[a] - n.target[a]; d = Math.max(d, Math.abs(e) / (n.dist * 0.02)); n.target[a] += e * k; }
    const moving = d > 0.004;
    if (moving) this.moved++;
    return moving;
  }

  get eye() {
    const { az, el, dist, target: t } = this.now, a = az * R, l = el * R;
    const e = [t[0] + Math.sin(a) * Math.cos(l) * dist, t[1] + Math.sin(l) * dist, t[2] + Math.cos(a) * Math.cos(l) * dist];
    e[1] = Math.max(e[1], 0.04);      // stay above the ground
    return e;
  }
  axes() { const z = normalize(sub(this.eye, this.now.target)), x = normalize(cross([0, 1, 0], z)); return [x, cross(z, x), z]; }

  // Unit ray through a point in normalised device coordinates.
  ray(nx, ny) {
    const [x, y, z] = this.axes(), t = Math.tan((this.fov * R) / 2);
    return normalize(add(add(scale(x, nx * t * this.aspect), scale(y, ny * t)), scale(z, -1)));
  }
  project(p) {
    const [x, y, z] = this.axes(), d = sub(p, this.eye), w = -dot(d, z), t = Math.tan((this.fov * R) / 2);
    return w > 0.02 ? [dot(d, x) / (w * t * this.aspect), dot(d, y) / (w * t), w] : null;
  }
  depth(p) { return -dot(sub(p, this.eye), this.axes()[2]); }
}
