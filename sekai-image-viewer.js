/*
 * Nightcord - A modern, modular real-time chat application
 * Copyright (C) 2025 The 25-ji-code-de Team
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, version 3 of the License.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * SEKAI Image Viewer - Lightweight image preview component
 *
 * Features:
 * - Full-screen preview
 * - Zoom in/out (mouse wheel + buttons)
 * - Rotate (90° increments)
 * - Pan/drag when zoomed
 * - Download image
 * - Keyboard shortcuts
 * - Touch gestures (pinch zoom)
 */

class SekaiImageViewer {
  constructor() {
    this.isOpen = false;
    this.currentImage = null;
    this.scale = 1;
    this.rotation = 0;
    this.translateX = 0;
    this.translateY = 0;
    this.isDragging = false;
    this.dragStartX = 0;
    this.dragStartY = 0;

    this.minScale = 0.1;
    this.maxScale = 8;
    this.scaleStep = 0.2;

    this.idleTimer = null;
    this.idleDelay = 3000;
    this.keyboardActive = false;
    
    this.wheelTimer = null;
    
    // Smooth zoom state
    this.targetScale = 1;
    this.isZooming = false;

    this.createViewer();
    this.media = new SekaiImageViewerMedia(this);
    this.bindEvents();
  }

  createViewer() {
    const viewer = document.createElement('dialog');
    viewer.className = 'sekai-image-viewer';
    viewer.setAttribute('aria-label', '图片预览');
    viewer.innerHTML = `
      <div class="sekai-viewer-backdrop"></div>
      <div class="sekai-viewer-container">
        <img class="sekai-viewer-image" alt="Preview">
        <div class="sekai-viewer-loading" aria-hidden="true">
          <div class="sekai-spinner"></div>
        </div>
      </div>
      
      <button type="button" class="sekai-viewer-close-fixed" title="关闭 (ESC)" aria-label="关闭">
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false">
          <line x1="18" y1="6" x2="6" y2="18"></line>
          <line x1="6" y1="6" x2="18" y2="18"></line>
        </svg>
      </button>

      <div class="sekai-viewer-info">
        <span class="sekai-viewer-filename"></span>
        <span class="sekai-viewer-status" role="status" aria-live="polite"></span>
      </div>

      <button type="button" class="sekai-viewer-original" hidden>查看原图</button>

      <div class="sekai-viewer-toolbar">
        <button type="button" class="sekai-viewer-btn" data-action="zoom-out" title="缩小 (Scroll Down)" aria-label="缩小">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false">
            <circle cx="11" cy="11" r="8"></circle>
            <path d="m21 21-4.35-4.35"></path>
            <line x1="8" y1="11" x2="14" y2="11"></line>
          </svg>
        </button>
        <span class="sekai-viewer-scale">100%</span>
        <button type="button" class="sekai-viewer-btn" data-action="zoom-in" title="放大 (Scroll Up)" aria-label="放大">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false">
            <circle cx="11" cy="11" r="8"></circle>
            <path d="m21 21-4.35-4.35"></path>
            <line x1="11" y1="8" x2="11" y2="14"></line>
            <line x1="8" y1="11" x2="14" y2="11"></line>
          </svg>
        </button>
        <button type="button" class="sekai-viewer-btn" data-action="rotate" title="旋转 (R)" aria-label="旋转">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false">
            <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2"></path>
          </svg>
        </button>
        <button type="button" class="sekai-viewer-btn" data-action="reset" title="重置 (Space)" aria-label="重置">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path>
            <path d="M3 3v5h5"></path>
          </svg>
        </button>
        <button type="button" class="sekai-viewer-btn" data-action="download" title="下载原图 (D)" aria-label="下载原图">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
        </button>
        <button type="button" class="sekai-viewer-btn" data-action="close" title="关闭 (ESC)" aria-label="关闭">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      </div>
    `;

    document.body.appendChild(viewer);
    this.viewer = viewer;
    this.backdrop = viewer.querySelector('.sekai-viewer-backdrop');
    this.container = viewer.querySelector('.sekai-viewer-container');
    this.image = viewer.querySelector('.sekai-viewer-image');
    this.loading = viewer.querySelector('.sekai-viewer-loading');
    this.toolbar = viewer.querySelector('.sekai-viewer-toolbar');
    this.scaleText = viewer.querySelector('.sekai-viewer-scale');
    this.filenameText = viewer.querySelector('.sekai-viewer-filename');
    this.fixedCloseBtn = viewer.querySelector('.sekai-viewer-close-fixed');
    this.originalBtn = viewer.querySelector('.sekai-viewer-original');
    this.statusText = viewer.querySelector('.sekai-viewer-status');
    this.downloadBtn = viewer.querySelector('[data-action="download"]');
  }

  bindEvents() {
    this.boundResetIdle = this.resetIdle.bind(this);
    
    // Fixed close button
    this.fixedCloseBtn.addEventListener('click', () => this.close());
    this.originalBtn.addEventListener('click', () => this.media.showOriginal());

    // Toolbar buttons
    this.toolbar.addEventListener('click', (e) => {
      const btn = e.target.closest('.sekai-viewer-btn');
      if (!btn || btn.disabled) return;

      const action = btn.dataset.action;
      switch (action) {
        case 'zoom-in': this.zoomIn(); break;
        case 'zoom-out': this.zoomOut(); break;
        case 'rotate': this.rotate(); break;
        case 'reset': this.reset(); break;
        case 'download': this.download(); break;
        case 'close': this.close(); break;
      }
    });

    this.viewer.addEventListener('cancel', event => {
      event.preventDefault();
      this.close();
    });
    this.viewer.addEventListener('focusin', () => this.resetIdle());
    this.viewer.addEventListener('focusout', () => this.resetIdle());
    this.viewer.addEventListener('pointerdown', this.boundResetIdle);
    this.viewer.addEventListener('keydown', event => {
      this.resetIdle(event);
      if (event.key !== 'Tab') return;
      const buttons = [...this.viewer.querySelectorAll('button')].filter(button => !button.hidden && !button.disabled);
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });

    // Backdrop click to close
    this.backdrop.addEventListener('click', () => this.close());

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;

      switch (e.key) {
        case 'Escape': e.preventDefault(); this.close(); break;
        case '+': case '=': this.zoomIn(); break;
        case '-': case '_': this.zoomOut(); break;
        case 'r': case 'R':
          if (e.shiftKey) {
            this.rotateCounterClockwise();
          } else {
            this.rotate();
          }
          break;
        case ' ':
          if (e.target.closest('button')) break;
          e.preventDefault(); this.reset(); break;
        case 'd': case 'D': this.download(); break;
      }
    });

    this.container.addEventListener('wheel', (e) => {
      if (!this.isOpen) return;
      e.preventDefault();
      this.resetIdle(e);

      // Smoother exponential zoom based on delta
      // Smaller factor for smoother control. e.deltaY is usually +-100 or +-53
      const zoomFactor = Math.exp(-e.deltaY * 0.001);

      const newScale = this.scale * zoomFactor;

      // Clamp to min/max before calculating translation
      const clampedScale = Math.max(this.minScale, Math.min(this.maxScale, newScale));

      // Only adjust translation if scale actually changed
      if (clampedScale !== this.scale) {
        // Calculate scaling relative to cursor position
        const rect = this.container.getBoundingClientRect();
        const offsetX = e.clientX - rect.left - rect.width / 2;
        const offsetY = e.clientY - rect.top - rect.height / 2;

        // Adjust translation to zoom towards cursor
        // Formula: newTrans = oldTrans + (cursorOffset - oldTrans) * (1 - zoomFactor)
        // This keeps the point under cursor stable
        const actualZoomFactor = clampedScale / this.scale;
        this.translateX += (offsetX - this.translateX) * (1 - actualZoomFactor);
        this.translateY += (offsetY - this.translateY) * (1 - actualZoomFactor);
      }

      this.setScale(clampedScale);

      // Force immediate update without transition for wheel to feel instant/snappy
      this.image.style.transition = 'none';
      this.updateTransform();

      // Debounce re-enabling transition
      clearTimeout(this.wheelTimer);
      this.wheelTimer = setTimeout(() => {
          this.image.style.transition = 'transform 0.2s cubic-bezier(0.19, 1, 0.22, 1)';
      }, 100);

    }, { passive: false });

    // Browsers can synthesize mouse events after a touch gesture.
    let lastTouchTime = -Infinity;
    const isTouchMouseEvent = (e) => {
      if (e.sourceCapabilities) return e.sourceCapabilities.firesTouchEvents;
      return Date.now() - lastTouchTime < 800;
    };

    // Drag to pan
    this.container.addEventListener('mousedown', (e) => {
      if (!this.isOpen || isTouchMouseEvent(e)) return;
      if (this.scale <= 1) return; // Only drag when zoomed
      
      this.isDragging = true;
      this.dragStartX = e.clientX - this.translateX;
      this.dragStartY = e.clientY - this.translateY;
      
      this.image.style.cursor = 'grabbing';
      this.image.style.transition = 'none'; // Disable transition for instant drag response
      e.preventDefault();
    });

    // Window mousemove to handle dragging outside container
    window.addEventListener('mousemove', (e) => {
      if (!this.isDragging) return;
      e.preventDefault();

      this.translateX = e.clientX - this.dragStartX;
      this.translateY = e.clientY - this.dragStartY;
      
      this.image.style.transform = 
        `translate(${this.translateX}px, ${this.translateY}px) scale(${this.scale}) rotate(${this.rotation}deg)`;
    });

    window.addEventListener('mouseup', () => {
      if (this.isDragging) {
        this.isDragging = false;
        this.image.style.cursor = this.scale > 1 ? 'grab' : 'default';
        this.image.style.transition = 'transform 0.2s cubic-bezier(0.19, 1, 0.22, 1)'; // Restore transition
        this.resetIdle();
      }
    });

    // Double tap/click handler
    const handleDoubleAction = (e) => {
      e.preventDefault();
      e.stopPropagation(); // Prevent bubbling issues
      
      if (this.scale > 1.1) { // Fuzzy compare against 1
        this.reset(); // Reset to fit
      } else {
        this.setScale(2.5); // Zoom to 2.5x
      }
    };

    // Double click (Desktop)
    this.container.addEventListener('dblclick', (e) => {
      if (!this.isOpen || isTouchMouseEvent(e)) return;
      if (e.target.tagName === 'BUTTON' || e.target.closest('button')) return;
      handleDoubleAction(e);
    });

    // Touch gestures (Pinch Zoom + Pan/Drag + Double Tap)
    let touchStartDistance = 0;
    let touchStartScale = 1;
    let lastTouchScale = 1;
    let lastTouchCenterX = 0;
    let lastTouchCenterY = 0;
    let isPinching = false;
    let isTouchDragging = false;
    let didPinch = false; // Remains true until every finger is lifted
    let didMove = false;
    let touchDragStartX = 0;
    let touchDragStartY = 0;
    let lastTapTime = 0;
    let lastTapX = 0;
    let lastTapY = 0;
    let singleTouchStartX = 0;
    let singleTouchStartY = 0;
    let singleTouchStartTime = 0;
    const TAP_THRESHOLD = 10; // Max movement in pixels to be considered a tap
    const DOUBLE_TAP_DELAY = 400; // Max time between taps in ms
    const MAX_TAP_DURATION = 400;

    this.resetTouchState = () => {
      isPinching = false;
      isTouchDragging = false;
      didPinch = false;
      didMove = false;
      singleTouchStartTime = 0;
      lastTapTime = 0;
    };

    const getTouchCenter = (touches) => {
      const rect = this.container.getBoundingClientRect();
      return {
        x: (touches[0].clientX + touches[1].clientX) / 2 - rect.left - rect.width / 2,
        y: (touches[0].clientY + touches[1].clientY) / 2 - rect.top - rect.height / 2
      };
    };

    const startPinch = (touches) => {
      touchStartDistance = Math.max(1, Math.hypot(
        touches[0].clientX - touches[1].clientX,
        touches[0].clientY - touches[1].clientY
      ));
      touchStartScale = this.scale;
      lastTouchScale = this.scale;
      const center = getTouchCenter(touches);
      lastTouchCenterX = center.x;
      lastTouchCenterY = center.y;
      isPinching = true;
      isTouchDragging = false;
      didPinch = true;
      lastTapTime = 0;
      this.image.style.transition = 'none';
    };

    const startSingleTouch = (touch) => {
      singleTouchStartX = touch.clientX;
      singleTouchStartY = touch.clientY;
      singleTouchStartTime = Date.now();
      touchDragStartX = touch.clientX - this.translateX;
      touchDragStartY = touch.clientY - this.translateY;
      isTouchDragging = false;
    };

    const movedBeyondTap = (touch) => Math.hypot(
      touch.clientX - singleTouchStartX,
      touch.clientY - singleTouchStartY
    ) > TAP_THRESHOLD;

    const renderTouchTransform = () => {
      this.image.style.transform =
        `translate(${this.translateX}px, ${this.translateY}px) scale(${this.scale}) rotate(${this.rotation}deg)`;
      this.scaleText.textContent = `${Math.round(this.scale * 100)}%`;
      this.image.style.cursor = isTouchDragging ? 'grabbing' : this.scale > 1 ? 'grab' : 'default';
    };

    this.container.addEventListener('touchstart', (e) => {
      if (!this.isOpen) return;
      lastTouchTime = Date.now();
      if (e.touches.length >= 2) {
        e.preventDefault();
        didPinch = true;
        lastTapTime = 0;
        isTouchDragging = false;
        isPinching = false;
        if (e.touches.length === 2) startPinch(e.touches);
      } else if (e.touches.length === 1) {
        didPinch = false;
        didMove = false;
        isPinching = false;
        startSingleTouch(e.touches[0]);
      }
    }, { passive: false });

    this.container.addEventListener('touchmove', (e) => {
      if (!this.isOpen) return;
      lastTouchTime = Date.now();
      this.resetIdle();

      if (e.touches.length >= 2) {
        e.preventDefault();
        didPinch = true;
        lastTapTime = 0;
        if (e.touches.length !== 2) {
          isPinching = false;
          isTouchDragging = false;
          return;
        }
        if (!isPinching) {
          startPinch(e.touches);
          return;
        }

        const distance = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        const scaleDelta = distance / touchStartDistance;
        const newScale = touchStartScale * scaleDelta;
        const clampedScale = Math.max(this.minScale, Math.min(this.maxScale, newScale));
        const center = getTouchCenter(e.touches);

        // Keep the image point under the previous midpoint under the new one.
        const zoomFactor = clampedScale / lastTouchScale;
        this.translateX = center.x + (this.translateX - lastTouchCenterX) * zoomFactor;
        this.translateY = center.y + (this.translateY - lastTouchCenterY) * zoomFactor;
        this.scale = clampedScale;
        lastTouchScale = clampedScale;
        lastTouchCenterX = center.x;
        lastTouchCenterY = center.y;

        if (this.scale <= 1) {
          this.translateX = 0;
          this.translateY = 0;
        }
        renderTouchTransform();
      } else if (e.touches.length === 1) {
        const touch = e.touches[0];
        if (isPinching) {
          isPinching = false;
          startSingleTouch(touch);
          return;
        }
        if (movedBeyondTap(touch)) {
          didMove = true;
          lastTapTime = 0;
        }
        if (didMove) {
          e.preventDefault();
          if (this.scale > 1) {
            isTouchDragging = true;
            this.image.style.transition = 'none';
            this.translateX = touch.clientX - touchDragStartX;
            this.translateY = touch.clientY - touchDragStartY;
            renderTouchTransform();
          }
        }
      }
    }, { passive: false });

    this.container.addEventListener('touchend', (e) => {
      if (!this.isOpen) return;
      lastTouchTime = Date.now();
      this.resetIdle();

      if (e.touches.length > 0) {
        // Every part of a multi-touch gesture is excluded from tap detection.
        didPinch = true;
        lastTapTime = 0;
        isPinching = false;
        isTouchDragging = false;
        if (e.touches.length === 2) startPinch(e.touches);
        else if (e.touches.length === 1) startSingleTouch(e.touches[0]);
        return;
      }

      const touch = e.changedTouches[0];
      const currentTime = Date.now();
      const isTap = e.changedTouches.length === 1 && !didPinch && !didMove &&
        !movedBeyondTap(touch) && currentTime - singleTouchStartTime <= MAX_TAP_DURATION;

      isPinching = false;
      isTouchDragging = false;
      didPinch = false;
      didMove = false;
      singleTouchStartTime = 0;
      this.updateTransform();

      if (!isTap || e.target.tagName === 'BUTTON' || e.target.closest('button')) {
        lastTapTime = 0;
        return;
      }

      const tapLength = currentTime - lastTapTime;
      const sameTapLocation = Math.hypot(touch.clientX - lastTapX, touch.clientY - lastTapY) < 50;
      if (tapLength > 0 && tapLength < DOUBLE_TAP_DELAY && sameTapLocation) {
        lastTapTime = 0;
        handleDoubleAction(e);
      } else {
        lastTapTime = currentTime;
        lastTapX = touch.clientX;
        lastTapY = touch.clientY;
      }
    }, { passive: false });

    this.container.addEventListener('touchcancel', () => {
      lastTouchTime = Date.now();
      this.resetTouchState();
      this.updateTransform();
    });
  }

  open(imageSrc, filename = '', options = {}) {
    this.messageTimestamp = Number(options.messageTimestamp);
    if (!this.isOpen) {
      this.previousFocus = document.activeElement;
      this.previousOverflow = document.body.style.overflow;
    }
    this.currentImage = imageSrc;
    this.isOpen = true;
    this.keyboardActive = false;
    this.resetTouchState();
    this.reset();

    this.viewer.classList.add('active');
    if (!this.viewer.open) this.viewer.showModal();
    this.fixedCloseBtn.focus({ preventScroll: true });
    this.loading.style.display = 'flex';
    this.image.style.opacity = '0';
    document.body.style.overflow = 'hidden';

    // Set filename
    this.filenameText.textContent = filename || this.getFilenameFromUrl(imageSrc);

    // Initial idle reset
    this.resetIdle();

    // Add activity listeners
    window.addEventListener('mousemove', this.boundResetIdle);
    window.addEventListener('touchstart', this.boundResetIdle);
    window.addEventListener('keydown', this.boundResetIdle);
    this.viewer.addEventListener('click', this.boundResetIdle);

    // Load image
    this.image.alt = filename || '图片预览';
    this.media.open(imageSrc, options);
  }

  close() {
    if (!this.isOpen) return;
    this.messageTimestamp = null;
    this.viewer.close();
    this.isOpen = false;
    this.media.cancel();
    this.resetTouchState();
    this.viewer.classList.remove('active');
    this.viewer.classList.remove('ui-hidden');
    clearTimeout(this.idleTimer);
    
    window.removeEventListener('mousemove', this.boundResetIdle);
    window.removeEventListener('touchstart', this.boundResetIdle);
    window.removeEventListener('keydown', this.boundResetIdle);
    this.viewer.removeEventListener('click', this.boundResetIdle);

    document.body.style.overflow = this.previousOverflow;
    if (this.previousFocus?.isConnected) this.previousFocus.focus({ preventScroll: true });
    this.image.src = '';
    this.reset();
  }

  resetIdle(event) {
    if (!this.isOpen) return;
    if (event?.type === 'keydown') this.keyboardActive = true;
    else if (['pointerdown', 'mousemove', 'touchstart', 'wheel'].includes(event?.type)) this.keyboardActive = false;
    this.viewer.classList.remove('ui-hidden');
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      // Pointer clicks and the initial focus also leave a button focused.
      // Only active keyboard navigation should keep the controls on screen.
      // :focus-visible can linger after Escape followed by a pointer reopen.
      const focused = document.activeElement;
      const controlFocused = this.keyboardActive && this.viewer.contains(focused) && focused.tagName === 'BUTTON';
      if (this.isOpen && !this.isDragging && !controlFocused && !this.media.pending && !this.media.downloading && !this.media.error) {
        this.viewer.classList.add('ui-hidden');
      }
    }, this.idleDelay);
  }

  zoomIn() {
    this.setScale(this.scale + this.scaleStep);
  }

  zoomOut() {
    this.setScale(this.scale - this.scaleStep);
  }

  setScale(newScale) {
    this.scale = Math.max(this.minScale, Math.min(this.maxScale, newScale));

    // Reset translation if zooming out to 1x
    if (this.scale <= 1) {
      this.translateX = 0;
      this.translateY = 0;
    }

    this.updateTransform();
  }

  rotate() {
    this.rotation = (this.rotation + 90) % 360;
    this.updateTransform();
  }

  rotateCounterClockwise() {
    this.rotation = (this.rotation - 90 + 360) % 360;
    this.updateTransform();
  }

  reset() {
    this.scale = 1;
    this.rotation = 0;
    this.translateX = 0;
    this.translateY = 0;
    this.updateTransform();
  }

  updateTransform() {
    this.image.style.transform =
      `translate(${this.translateX}px, ${this.translateY}px) scale(${this.scale}) rotate(${this.rotation}deg)`;

    // Only update transition if not dragging
    if (!this.isDragging) {
      this.image.style.transition = 'transform 0.2s cubic-bezier(0.19, 1, 0.22, 1)';
    }

    this.scaleText.textContent = `${Math.round(this.scale * 100)}%`;
    this.image.style.cursor = this.scale > 1 ? 'grab' : 'default';
  }

  download() {
    return this.media.download();
  }

  getFilenameFromUrl(url) {
    try {
      const urlObj = new URL(url);
      const pathname = urlObj.pathname;
      return pathname.split('/').pop() || 'image.jpg';
    } catch {
      return 'image.jpg';
    }
  }
}

// Create global instance
window.sekaiImageViewer = new SekaiImageViewer();
