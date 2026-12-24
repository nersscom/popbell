const { room } = require('../lib/phone');

/** As long as the transition in index.wxss. */
const MOVE_MS = 320;
const HALF = 0.74;
/** A lower half would have no room for an answer. */
const MIN_HALF = 440;
/** A flick this fast, in pixels per millisecond, decides on its own where the sheet goes. */
const FLICK = 0.5;

/**
 * A panel that comes up from below. It always has its full height and is only moved, so opening, dragging and
 * expanding never lay out the conversation again. The foot is moved the other way by the same amount, which keeps it at
 * the bottom of the screen or on the keyboard. The body ends above the foot; it is shortened after a movement and
 * lengthened before one, when nobody can see it.
 */
Component({
  options: { multipleSlots: true },
  properties: {
    /** closed, half or full. */
    level: { type: String, value: 'closed' },
    /** Height of the keyboard in pixels. */
    keyboard: { type: Number, value: 0 },
    look: { type: String, value: '' },
    theme: { type: String, value: 'light' },
    label: { type: String, value: '' },
    resizeLabel: { type: String, value: '' },
  },
  data: { visible: false, moving: false, veil: 0, height: 600, y: 600, lift: 0, gap: 0 },
  observers: {
    'level, keyboard'() {
      this.move();
    },
  },
  lifetimes: {
    detached() {
      clearTimeout(this.settling);
    },
  },
  methods: {
    noop() {},

    /** How far the half-open sheet is below the full one. */
    drop() {
      const { height, full } = room();
      return Math.max(0, full - Math.max(MIN_HALF, Math.round(height * HALF)));
    },

    move() {
      if (this.drag) return;
      const { level, keyboard } = this.properties;
      const { full } = room();
      const { visible } = this.data;
      const open = level !== 'closed';
      if (!visible && !open) return;
      clearTimeout(this.settling);
      const down = level === 'half' && !keyboard ? this.drop() : 0;
      const lift = open ? down + keyboard : this.data.lift;
      const next = { moving: true, height: full, y: open ? down : full, lift, veil: open ? 1 : 0 };
      if (lift < this.data.gap) next.gap = lift;
      const settle = () => {
        clearTimeout(this.settling);
        this.settling = setTimeout(() => {
          this.setData({ moving: false, gap: lift, visible: open });
          this.triggerEvent('settled');
        }, MOVE_MS + 20);
      };
      if (visible) {
        this.setData(next, settle);
        return;
      }
      // Drawn below the screen first, so that there is something to move.
      this.setData({ visible: true, moving: false, height: full, y: full, lift, gap: lift }, () => {
        this.triggerEvent('shown');
        setTimeout(() => this.setData(next, settle), 30);
      });
    },

    resize() {
      this.go(this.properties.level === 'full' ? 'half' : 'full');
    },

    go(level) {
      if (level === this.properties.level) this.move();
      else this.triggerEvent('level', { level });
    },

    close() {
      this.triggerEvent('level', { level: 'closed' });
    },

    grab({ touches }) {
      clearTimeout(this.settling);
      if (this.properties.keyboard) wx.hideKeyboard({ fail() {} });
      const { clientY } = touches[0];
      this.drag = {
        from: clientY,
        start: this.data.y,
        drop: this.drop(),
        last: clientY,
        at: Date.now(),
        speed: 0,
      };
    },

    pull({ touches }) {
      const { drag } = this;
      if (!drag) return;
      const { clientY } = touches[0];
      const now = Date.now();
      drag.speed = (clientY - drag.last) / Math.max(1, now - drag.at);
      drag.last = clientY;
      drag.at = now;
      const y = Math.max(0, drag.start + clientY - drag.from);
      this.setData({ moving: false, y, lift: Math.min(y, drag.drop), gap: 0 });
    },

    release() {
      const { drag } = this;
      this.drag = null;
      if (!drag) return;
      if (drag.last === drag.from) {
        this.move();
        return;
      }
      const { y, height } = this.data;
      const { drop, speed } = drag;
      if (speed > FLICK) this.go(y > drop ? 'closed' : 'half');
      else if (speed < -FLICK) this.go('full');
      else if (y > (drop + height) / 2) this.go('closed');
      else this.go(y > drop / 2 ? 'half' : 'full');
    },
  },
});
