'use strict';

// PortMaster PMJS compatibility & performance adapter for Welcome to Elderfield (v1.0.5, RPG Maker MZ + FOSSIL v1.0.12).
// 1. Transparently redirects .woff font registrations to decompressed .ttf siblings + Cyrillic/CJK fallbacks.
// 2. Delegates PIXI.Renderer.prototype.render to PMJS NativeRenderer own .render (fixes WTE_UMC_GPU_Core lighting).
// 3. Shims missing Web DOM globals (HTMLMediaElement, HTMLElement, FontFace, document.fonts, UI events).
// 4. Bridges FOSSIL v1.0.12 directly into PMJS's synchronous PluginManager pipeline (preserving WTE_MasterDamage.js.js).
// 5. Clamps oversized tileset atlases (>1024px) & normalizes PixiJS 5 WebGL blendModes (>3 -> NORMAL).
// 6. Performance optimizations (zero visual degradation):
//    - O(1) dirty-cached Tilemap.Layer render contract (avoids per-frame full-tile-array rebuild & comparison).
//    - WindowLayer render contract accepting VisuMZ_0_CoreEngine.render (restores window overlap clipping, 0 exceptions).
//    - Fast no-op for empty non-ScreenSprite PIXI.Graphics debug overlays.
//    - Neutral fallback filter encoder + temporary pruning of neutral/unsupported WebGL filters around scene encode.
//    - Skips unsupported Container.mask assignments in WTE_Dust/WTE_Splashes/WTE_Sparks/WTE_ParallaxSnow.
//    - Lazy-attach pools for WTE_Geysers (1,000 anchors) & WTE_EventChain (30 indicators) -> 28x smaller Tilemap tree.
//    - Indexed core update loops, closed/hidden window & empty Sprite_Picture fast-paths, ShowUiOnMap=false fast-path.
//    - Fractional logic-tick accumulator (prevents RMMZ 2-tick hysteresis trap while keeping exact 60.0Hz speed).
//    - Zero-alloc WTE_UniversalInteraction.setNonEnum, cached Hendrix gamepad key lookup, dead WebGL uniform skip.

(function() {
  // ---------------------------------------------------------------------------
  // 1. WOFF -> TTF font redirection + Cyrillic/CJK glyph fallbacks
  // ---------------------------------------------------------------------------
  if (globalThis.PMJS && PMJS.fonts && typeof PMJS.fonts.registerFace === 'function') {
    var origRegisterFace = PMJS.fonts.registerFace;
    PMJS.fonts.registerFace = function(family, filePath, options) {
      if (typeof filePath === 'string' && /\.woff(?:[?#].*)?$/i.test(filePath)) {
        var norm = PMJS.fonts.normalizeFontUrl(filePath, options && options.basePath);
        if (norm && /\.woff$/i.test(norm)) {
          var ttfPath = norm.replace(/\.woff$/i, '.ttf');
          var exists = false;
          try {
            exists = Boolean(NativeHost.fs && NativeHost.fs.exists(ttfPath));
          } catch (_) {}
          if (exists) {
            return origRegisterFace.call(this, family, ttfPath, options);
          }
        }
      }
      return origRegisterFace.call(this, family, filePath, options);
    };

    if (typeof PMJS.fonts.resolveDescriptor === 'function') {
      var origResolveDescriptor = PMJS.fonts.resolveDescriptor;
      var fallbackCandidates = [
        { family: 'NotoSemi', path: 'fonts/NotoSemi.ttf' },
        { family: 'chinesemsyh', path: 'fonts/chinesemsyh.ttf' }
      ];
      var verifiedFallbacks = null;
      PMJS.fonts.resolveDescriptor = function(canvasFontString) {
        var resolved = origResolveDescriptor.call(this, canvasFontString);
        if (!resolved || !Array.isArray(resolved.faces)) return resolved;
        if (verifiedFallbacks === null) {
          verifiedFallbacks = fallbackCandidates.filter(function(fb) {
            try {
              return Boolean(NativeHost.fs && NativeHost.fs.exists(fb.path));
            } catch (_) {
              return false;
            }
          });
        }
        for (var i = 0; i < verifiedFallbacks.length; i++) {
          var fb = verifiedFallbacks[i];
          if (!resolved.faces.some(function(f) { return f && f.path === fb.path; })) {
            resolved.faces.push(fb);
          }
        }
        return resolved;
      };
    }
  }

  // ---------------------------------------------------------------------------
  // 1b. PIXI.Renderer.prototype.render delegation (fixes WTE_UMC_GPU_Core)
  // ---------------------------------------------------------------------------
  if (typeof PIXI !== 'undefined' && PIXI.Renderer && PIXI.Renderer.prototype &&
      typeof PIXI.Renderer.prototype.render === 'function') {
    var stockPixiProtoRender = PIXI.Renderer.prototype.render;
    var delegatingProtoRender = false;
    PIXI.Renderer.prototype.render = function() {
      if (!delegatingProtoRender && this &&
          Object.prototype.hasOwnProperty.call(this, 'render') &&
          typeof this.render === 'function') {
        delegatingProtoRender = true;
        try {
          return this.render.apply(this, arguments);
        } finally {
          delegatingProtoRender = false;
        }
      }
      return stockPixiProtoRender.apply(this, arguments);
    };
  }

  // ---------------------------------------------------------------------------
  // 2. Web DOM Shims (HTMLMediaElement, FontFace, document.fonts, UI events)
  // ---------------------------------------------------------------------------
  if (typeof globalThis.HTMLMediaElement === 'undefined') {
    if (typeof globalThis.HTMLVideoElement === 'function') {
      globalThis.HTMLMediaElement = globalThis.HTMLVideoElement;
    } else {
      globalThis.HTMLMediaElement = function HTMLMediaElement() {};
      globalThis.HTMLMediaElement.prototype.play = function() { return Promise.resolve(); };
      globalThis.HTMLMediaElement.prototype.pause = function() {};
    }
  }
  if (typeof globalThis.HTMLElement === 'undefined' && typeof globalThis.Element === 'function') {
    globalThis.HTMLElement = globalThis.Element;
  }

  if (typeof globalThis.FontFace === 'undefined') {
    globalThis.FontFace = function FontFace(family, source, descriptors) {
      this.family = String(family || '').trim().replace(/^['"]|['"]$/g, '');
      this.source = String(source || '');
      this.style = (descriptors && descriptors.style) || 'normal';
      this.weight = (descriptors && descriptors.weight) || '400';
      this.status = 'unloaded';
      this._url = '';
      var match = /url\(\s*['"]?([^'")]+)['"]?\s*\)/i.exec(this.source);
      this._url = match ? match[1].trim() : this.source.trim();
      var self = this;
      this.loaded = new Promise(function(resolve, reject) {
        self._resolveLoaded = resolve;
        self._rejectLoaded = reject;
      });
    };
    globalThis.FontFace.prototype.load = function() {
      var self = this;
      this.status = 'loading';
      var ok = false;
      try {
        if (globalThis.PMJS && PMJS.fonts && this.family && this._url) {
          var registered = PMJS.fonts.registerFace(this.family, this._url, {
            fromGame: true,
            style: this.style,
            weight: this.weight
          });
          ok = Boolean(registered && PMJS.fonts.isFamilyLoaded(this.family));
        }
      } catch (err) {
        this.status = 'error';
        if (this._rejectLoaded) this._rejectLoaded(err);
        return Promise.reject(err);
      }
      if (ok) {
        this.status = 'loaded';
        if (this._resolveLoaded) this._resolveLoaded(this);
        return Promise.resolve(this);
      }
      this.status = 'error';
      var error = new Error('FontFace failed to load: ' + this.family + ' (' + this._url + ')');
      if (this._rejectLoaded) this._rejectLoaded(error);
      return Promise.reject(error);
    };
  }

  if (typeof document !== 'undefined' && !document.fonts) {
    var fontSet = new Set();
    document.fonts = {
      status: 'loaded',
      add: function(face) {
        fontSet.add(face);
        if (face && face.family && face._url && globalThis.PMJS && PMJS.fonts) {
          PMJS.fonts.registerFace(face.family, face._url, {
            fromGame: true,
            style: face.style,
            weight: face.weight
          });
        }
        return this;
      },
      delete: function(face) { return fontSet.delete(face); },
      has: function(face) { return fontSet.has(face); },
      clear: function() { fontSet.clear(); },
      forEach: function(cb, thisArg) { fontSet.forEach(cb, thisArg); },
      values: function() { return fontSet.values(); },
      entries: function() { return fontSet.entries(); },
      keys: function() { return fontSet.keys(); },
      check: function(font) {
        if (globalThis.PMJS && PMJS.fonts) {
          var desc = PMJS.fonts.parseDescriptor(font);
          return desc.families.some(function(f) { return PMJS.fonts.isFamilyLoaded(f); });
        }
        return true;
      },
      load: function() { return Promise.resolve(Array.from(fontSet)); }
    };
    document.fonts.ready = Promise.resolve(document.fonts);
    Object.defineProperty(document.fonts, 'size', {
      get: function() { return fontSet.size; }
    });
  }

  ['MouseEvent', 'KeyboardEvent', 'TouchEvent', 'PointerEvent', 'WheelEvent', 'CustomEvent'].forEach(function(name) {
    if (typeof globalThis[name] === 'undefined') {
      globalThis[name] = function(type, init) {
        this.type = String(type || '');
        this.bubbles = Boolean(init && init.bubbles);
        this.cancelable = Boolean(init && init.cancelable);
        this.defaultPrevented = false;
        this.preventDefault = function() { this.defaultPrevented = true; };
        this.stopPropagation = function() {};
        if (init && typeof init === 'object') Object.assign(this, init);
      };
    }
  });

  // ---------------------------------------------------------------------------
  // 3. FOSSIL v1.0.12 Bridge
  // ---------------------------------------------------------------------------
  function extractFunctionBody(fn) {
    if (typeof fn !== 'function') return '';
    var src = fn.toString();
    var start = src.indexOf('{');
    var end = src.lastIndexOf('}');
    if (start < 0 || end <= start) return '';
    return src.slice(start + 1, end);
  }

  function evalGlobal(code, label) {
    if (!code || !code.trim()) return;
    try {
      (0, eval)(code);
    } catch (error) {
      console.error('[elderfield-patch] FOSSIL eval failed (' + label + '):', error);
      throw error;
    }
  }

  var fossilTruncated = false;

  PMJS.plugins.interceptLoad('FOSSIL', 'pmjs-elderfield.fossil', function(next) {
    return next(function(source) {
      var marker = 'if(typeof(scriptUrls)!=="undefined")';
      var idx = source.indexOf(marker);
      if (idx < 0) {
        console.warn('[elderfield-patch] FOSSIL.js marker not found; loading unmodified');
        return source;
      }
      fossilTruncated = true;
      var trimmed = source.slice(0, idx);
      trimmed = trimmed.replace(
        /documentBodyList\[elementIndex\]\.outerHTML\.contains\(/g,
        'String(documentBodyList[elementIndex] && documentBodyList[elementIndex].outerHTML || "").includes('
      );
      return trimmed + '\n// [elderfield-patch] truncated FOSSIL index/main redirect blocks\n';
    });
  });

  // Skip unsupported Container.mask assignments in ambient VFX plugins (pmjs doesn't
  // support Container.mask; leaving them set throws RenderingGap every frame).
  ['WTE_Dust', 'WTE_Splashes', 'WTE_Sparks'].forEach(function(pluginName) {
    PMJS.plugins.interceptLoad(pluginName, 'pmjs-elderfield.nomask.' + pluginName, function(next) {
      return next(function(source) {
        return source.replace(
          /this\._layerContainer\.mask\s*=\s*this\._maskSprite\s*;/g,
          'if (this._maskSprite) this._maskSprite.visible = false; /* [elderfield-patch] pmjs no Container.mask */'
        );
      });
    });
  });
  PMJS.plugins.interceptLoad('WTE_ParallaxSnow', 'pmjs-elderfield.nomask.WTE_ParallaxSnow', function(next) {
    return next(function(source) {
      return source.replace(
        /sprite\.mask\s*=\s*maskSprite\s*;/g,
        'if (maskSprite) maskSprite.visible = false; /* [elderfield-patch] pmjs no Container.mask */'
      );
    });
  });

  // Lazy-attach WTE_Geysers particle anchors only while active.
  // Stock plugin permanently inserts 1,000 invisible Containers + 1,000 Sprites into
  // Tilemap.children, causing 16x tilemap sort/update/transform/encode overhead every frame.
  PMJS.plugins.interceptLoad('WTE_Geysers', 'pmjs-elderfield.lazy-geysers', function(next) {
    return next(function(source) {
      var patched = source
        .replace(
          /if\s*\(\s*this\._tilemap\s*\)\s*\{\s*this\._tilemap\.addChild\(\s*anchor\s*\)\s*;\s*\}/,
          '/* [elderfield-patch] lazy-attach geyser anchors only while active */'
        )
        .replace(
          /p\.anchor\.visible\s*=\s*true\s*;\s*p\.anchor\.z\s*=\s*targetZ\s*;/,
          'p.anchor.visible = true; p.anchor.z = targetZ; if (this._tilemap && p.anchor.parent !== this._tilemap) this._tilemap.addChild(p.anchor);'
        )
        .replace(
          /p\.anchor\.visible\s*=\s*false\s*;/,
          'p.anchor.visible = false; if (this._tilemap && p.anchor.parent === this._tilemap) this._tilemap.removeChild(p.anchor);'
        );
      if (patched !== source) {
        console.log('[elderfield-patch] WTE_Geysers lazy-attach pool active');
      }
      return patched;
    });
  });

  // Lazy-attach WTE_EventChain's 30 Sprite_ChainIndicator sprites only while active.
  PMJS.plugins.interceptLoad('WTE_EventChain', 'pmjs-elderfield.lazy-chain-ind', function(next) {
    return next(function(source) {
      var patched = source
        .replace(
          /this\._chainIndicatorSprites\.push\(\s*sprite\s*\)\s*;\s*this\._tilemap\.addChild\(\s*sprite\s*\)\s*;/,
          'this._chainIndicatorSprites.push(sprite); /* [elderfield-patch] lazy-attach only while active */'
        )
        .replace(
          /Spriteset_Map\.prototype\.updateChainIndicators\s*=\s*function\s*\(\)\s*\{[\s\S]*?sprite\.visible\s*=\s*false;\s*\}\s*\}\s*\};/,
          'Spriteset_Map.prototype.updateChainIndicators = function() {\n' +
          '        if (!this._chainIndicatorSprites) return;\n' +
          '        const activeCoords = $gameTemp._chainIndicators;\n' +
          '        const activeLen = activeCoords ? activeCoords.length : 0;\n' +
          '        if (activeLen === 0 && !this._efChainActive) return;\n' +
          '        this._efChainActive = activeLen > 0;\n' +
          '        const tm = this._tilemap;\n' +
          '        for (let i = 0; i < this._chainIndicatorSprites.length; i++) {\n' +
          '            const sprite = this._chainIndicatorSprites[i];\n' +
          '            if (i < activeLen) {\n' +
          '                const coord = activeCoords[i];\n' +
          '                sprite.setup(coord.x, coord.y);\n' +
          '                if (tm && sprite.parent !== tm) tm.addChild(sprite);\n' +
          '            } else if (sprite.visible || (tm && sprite.parent === tm)) {\n' +
          '                sprite.visible = false;\n' +
          '                if (tm && sprite.parent === tm) tm.removeChild(sprite);\n' +
          '            }\n' +
          '        }\n' +
          '    };'
        );
      if (patched !== source) {
        console.log('[elderfield-patch] WTE_EventChain lazy-attach indicators active');
      }
      return patched;
    });
  });

  // Skip WTE_CustomWindowCorners per-tick work on closed/hidden windows & cache blacklist.
  PMJS.plugins.interceptLoad('WTE_CustomWindowCorners', 'pmjs-elderfield.fast-corners', function(next) {
    return next(function(source) {
      return source.replace(
        /if\s*\(\s*this\._wteCornersWrapper\s*&&\s*this\._frameSprite\s*\)\s*\{/,
        'if (this._wteCornersWrapper && this._frameSprite) { if (!this.visible || (this._openness <= 0 && !this._opening && !this._closing)) return;'
      ).replace(
        /const\s+isBlacklisted\s*=\s*WTE_CORNERS\.blacklist\.includes\(\s*this\.constructor\.name\s*\)\s*;/,
        'if (this._efCornerBL === undefined) this._efCornerBL = WTE_CORNERS.blacklist.includes(this.constructor.name); const isBlacklisted = this._efCornerBL;'
      );
    });
  });

  // Skip dead per-tick JS uniform packing / node sorting in unsupported custom WebGL
  // post-process filter plugins (keeps $gameScreen/$gameSystem transition states intact).
  PMJS.plugins.interceptLoad('WTE_HD2DBloom', 'pmjs-elderfield.skip-bloom-cpu', function(next) {
    return next(function(source) {
      return source.replace(
        /if\s*\(\s*\$gameMap\.width\(\)\s*>\s*0\s*&&\s*!this\._nodesGenerated\s*\)\s*\{/,
        'return; /* [elderfield-patch] skip unsupported WebGL bloom uniform CPU work */ if ($gameMap.width() > 0 && !this._nodesGenerated) {'
      );
    });
  });
  PMJS.plugins.interceptLoad('WTE_HD2D_Filter', 'pmjs-elderfield.skip-hd2d-cpu', function(next) {
    return next(function(source) {
      return source.replace(
        /\/\/\s*---\s*3\.\s*UNIFORM UPDATES\s*---/,
        'return; /* [elderfield-patch] skip unsupported WebGL HD2D uniform CPU work */ // --- 3. UNIFORM UPDATES ---'
      );
    });
  });

  // Avoid per-call Object.getOwnPropertyDescriptor allocations in WTE_UniversalInteraction.setNonEnum
  // and relax idle-only re-scan interval (movement/turns/inputs still trigger immediate 0-frame scans).
  PMJS.plugins.interceptLoad('WTE_UniversalInteraction', 'pmjs-elderfield.fast-ui-interact', function(next) {
    return next(function(source) {
      var patched = source
        .replace(
          /function\s+setNonEnum\(\s*obj\s*,\s*prop\s*,\s*val\s*\)\s*\{[\s\S]*?obj\[prop\]\s*=\s*val;\s*\}\s*\}/,
          'function setNonEnum(obj, prop, val) {\n' +
          '        if (!obj) return;\n' +
          '        if (Object.prototype.hasOwnProperty.call(obj, prop) && !Object.prototype.propertyIsEnumerable.call(obj, prop)) {\n' +
          '            obj[prop] = val;\n' +
          '            return;\n' +
          '        }\n' +
          '        Object.defineProperty(obj, prop, { value: val, writable: true, configurable: true, enumerable: false });\n' +
          '    }'
        )
        .replace(
          /(\}\s*else\s*\{\s*if\s*\(\s*this\._wteScanTimer\s*>\s*0\s*&&\s*this\._wteNearbyEvents\s*\)\s*\{\s*this\._wteScanTimer--;\s*\}\s*else\s*\{\s*needsUpdate\s*=\s*true;\s*)this\._wteScanTimer\s*=\s*scanDelayFrames\s*;/,
          '$1this._wteScanTimer = Math.max(scanDelayFrames, 15);'
        );
      if (patched !== source) {
        console.log('[elderfield-patch] WTE_UniversalInteraction zero-alloc setNonEnum active');
      }
      return patched;
    });
  });

  // Cache case-insensitive GamepadButtons index lookups in Hendrix_Keyboard_Gamepad.checkCustomButtons.
  PMJS.plugins.interceptLoad('Hendrix_Keyboard_Gamepad', 'pmjs-elderfield.fast-hendrix-gp', function(next) {
    return next(function(source) {
      var patched = source.replace(
        /let\s+gpButtonIndex\s*=\s*GamepadButtons\[gamepadKey\];[\s\S]*?gpButtonIndex\s*=\s*GamepadButtons\[gpKey\];\s*\}\s*\}/,
        'const _efGpMap = (checkCustomButtons._efGpMap || (checkCustomButtons._efGpMap = Object.create(null)));\n' +
        '                    let gpButtonIndex = _efGpMap[gamepadKey];\n' +
        '                    if (gpButtonIndex === undefined) {\n' +
        '                        gpButtonIndex = GamepadButtons[gamepadKey];\n' +
        '                        if (gpButtonIndex === undefined) gpButtonIndex = GamepadButtons[gamepadKey.toUpperCase()];\n' +
        '                        if (gpButtonIndex === undefined) {\n' +
        '                            const lc = gamepadKey.toLowerCase();\n' +
        '                            const gpKey = Object.keys(GamepadButtons).find(k => k.toLowerCase() === lc);\n' +
        '                            if (gpKey) gpButtonIndex = GamepadButtons[gpKey];\n' +
        '                        }\n' +
        '                        _efGpMap[gamepadKey] = gpButtonIndex === undefined ? -1 : gpButtonIndex;\n' +
        '                    }\n' +
        '                    if (gpButtonIndex === -1) gpButtonIndex = undefined;'
      );
      if (patched !== source) {
        console.log('[elderfield-patch] Hendrix_Keyboard_Gamepad cached button lookup active');
      }
      return patched;
    });
  });

  // Replace SRD_Equip_New_Indicator's 60Hz full Window_EquipSlot.refresh() loop (which drops
  // Scene_Equip to ~4.7 FPS whenever a newly-acquired equipment slot has a blinking "New!" badge)
  // with lightweight child Sprite badges whose opacity pulses in O(1) with zero canvas redraws.
  PMJS.plugins.interceptLoad('SRD_Equip_New_Indicator', 'pmjs-elderfield.fast-equip-new-badge', function(next) {
    return next(function(source) {
      var patched = source.replace(
        /Window_EquipSlot\.prototype\.drawSlotNewIndicator\s*=\s*function\s*\(\s*index\s*\)\s*\{[\s\S]*?const\s+_Window_EquipSlot_update\s*=\s*Window_EquipSlot\.prototype\.update;[\s\S]*?\};\s*(?=\/\/\s*======)/,
        'const _efNewBadgeCache = Object.create(null);\n' +
        '    function _efGetNewBadgeBitmap(win) {\n' +
        '        const label = (typeof window.Hendrix_Localization === "function")\n' +
        '            ? String(window.Hendrix_Localization("New!") || "New!")\n' +
        '            : "New!";\n' +
        '        const fontSize = Math.max(8, $gameSystem.mainFontSize() - 6);\n' +
        '        const fontFace = $gameSystem.mainFontFace();\n' +
        '        const lh = win.lineHeight();\n' +
        '        const key = label + "|" + fontFace + "|" + fontSize + "|" + lh;\n' +
        '        let entry = _efNewBadgeCache[key];\n' +
        '        if (!entry) {\n' +
        '            const tmp = new Bitmap(1, 1);\n' +
        '            tmp.fontFace = fontFace;\n' +
        '            tmp.fontSize = fontSize;\n' +
        '            const textWidth = Math.ceil(tmp.measureTextWidth(label));\n' +
        '            tmp.destroy();\n' +
        '            const bmp = new Bitmap(Math.max(16, textWidth + 12), Math.max(16, lh));\n' +
        '            bmp.fontFace = fontFace;\n' +
        '            bmp.fontSize = fontSize;\n' +
        '            bmp.textColor = "#FFFF00";\n' +
        '            bmp.outlineColor = ColorManager.outlineColor ? ColorManager.outlineColor() : "rgba(0, 0, 0, 0.6)";\n' +
        '            bmp.outlineWidth = 3;\n' +
        '            bmp.drawText(label, 2, 0, textWidth + 8, lh, "left");\n' +
        '            entry = { bitmap: bmp, textWidth: textWidth };\n' +
        '            _efNewBadgeCache[key] = entry;\n' +
        '        }\n' +
        '        return entry;\n' +
        '    }\n' +
        '    const _Window_EquipSlot_refresh_efBadge = Window_EquipSlot.prototype.refresh;\n' +
        '    Window_EquipSlot.prototype.refresh = function() {\n' +
        '        if (this._efNewBadges) {\n' +
        '            for (let i = 0; i < this._efNewBadges.length; i++) {\n' +
        '                this._efNewBadges[i].visible = false;\n' +
        '            }\n' +
        '        }\n' +
        '        this._efNewBadgeCount = 0;\n' +
        '        _Window_EquipSlot_refresh_efBadge.call(this);\n' +
        '    };\n' +
        '    Window_EquipSlot.prototype.drawSlotNewIndicator = function(index) {\n' +
        '        const rect = this.itemLineRect(index);\n' +
        '        const entry = _efGetNewBadgeBitmap(this);\n' +
        '        if (!this._efNewBadges) this._efNewBadges = [];\n' +
        '        const slotIdx = this._efNewBadgeCount || 0;\n' +
        '        let sp = this._efNewBadges[slotIdx];\n' +
        '        if (!sp) {\n' +
        '            sp = new Sprite();\n' +
        '            this._efNewBadges.push(sp);\n' +
        '            if (typeof this.addInnerChild === "function") this.addInnerChild(sp);\n' +
        '            else this.addChild(sp);\n' +
        '        }\n' +
        '        const pad = typeof this.addInnerChild === "function" ? 0 : this.padding;\n' +
        '        sp.bitmap = entry.bitmap;\n' +
        '        sp.x = rect.x + rect.width - entry.textWidth - 14 + pad;\n' +
        '        sp.y = rect.y - 2 + pad;\n' +
        '        sp.opacity = Math.abs(Math.sin(Graphics.frameCount * 0.04)) * 155 + 100;\n' +
        '        sp.visible = true;\n' +
        '        this._efNewBadgeCount = slotIdx + 1;\n' +
        '    };\n' +
        '    const _Window_EquipSlot_update = Window_EquipSlot.prototype.update;\n' +
        '    Window_EquipSlot.prototype.update = function() {\n' +
        '        _Window_EquipSlot_update.call(this);\n' +
        '        if (this.visible && this._efNewBadgeCount > 0 && this._efNewBadges) {\n' +
        '            const flash = Math.abs(Math.sin(Graphics.frameCount * 0.04)) * 155 + 100;\n' +
        '            for (let i = 0; i < this._efNewBadgeCount; i++) {\n' +
        '                this._efNewBadges[i].opacity = flash;\n' +
        '            }\n' +
        '        }\n' +
        '    };\n\n    '
      );
      if (patched !== source) {
        console.log('[elderfield-patch] SRD_Equip_New_Indicator sprite-pulse optimization active');
      }
      return patched;
    });
  });

  // Patch core rmmz_core update loops & RMMZ fractional logic-tick accumulator BEFORE plugins wrap
  // them so all plugin wrappers (VisuMZ, ActSeqImpact hitstop, etc.) keep working identically.
  PMJS.phases.on('beforePlugins', 'pmjs-elderfield.core-fast-loops', function() {
    if (typeof Sprite !== 'undefined' && Sprite.prototype) {
      Sprite.prototype.update = function() {
        var ch = this.children;
        for (var i = 0, len = ch.length; i < len; i++) {
          var child = ch[i];
          if (child && child.update) child.update();
        }
      };
    }
    if (typeof TilingSprite !== 'undefined' && TilingSprite.prototype) {
      TilingSprite.prototype.update = function() {
        var ch = this.children;
        for (var i = 0, len = ch.length; i < len; i++) {
          var child = ch[i];
          if (child && child.update) child.update();
        }
      };
    }
    if (typeof Tilemap !== 'undefined' && Tilemap.prototype) {
      Tilemap.prototype.update = function() {
        this.animationCount++;
        this.animationFrame = Math.floor(this.animationCount / 30);
        var ch = this.children;
        for (var i = 0, len = ch.length; i < len; i++) {
          var child = ch[i];
          if (child && child.update) child.update();
        }
      };
    }
    if (typeof Window !== 'undefined' && Window.prototype) {
      Window.prototype.update = function() {
        if (this.active) {
          this._animationCount++;
        }
        if (!this.visible || (this._openness <= 0 && !this._opening && !this._closing)) {
          return;
        }
        var ch = this.children;
        for (var i = 0, len = ch.length; i < len; i++) {
          var child = ch[i];
          if (child && child.update) child.update();
        }
      };
    }
    // Exact fractional logic-tick accumulator (same algorithm as pmjs omori.logic-timing).
    // Stock RMMZ Math.round(_smoothDeltaTime) traps frames in 2 ticks/frame whenever
    // frame time exceeds 25ms (deltaTime >= 1.5), over-stepping simulation past 60Hz and
    // capping FPS at ~28-32. Fractional accumulation keeps exact 60.0Hz speed while
    // alternating 1 and 2 ticks cleanly.
    if (typeof SceneManager !== 'undefined' &&
        typeof SceneManager.determineRepeatNumber === 'function') {
      var origDetermineRepeat = SceneManager.determineRepeatNumber;
      var efTickDebt = 0;
      var efLastTickTime = null;
      SceneManager.determineRepeatNumber = function(deltaTime) {
        if (!Number.isFinite(deltaTime) || deltaTime < 0) {
          efTickDebt = 0;
          efLastTickTime = null;
          return origDetermineRepeat.apply(this, arguments);
        }
        var now = performance.now();
        var total = efTickDebt + deltaTime;
        if ((efLastTickTime !== null && now - efLastTickTime >= 250) || total >= 15) {
          total = Math.min(total, 2);
        }
        efLastTickTime = now;
        var steps = Math.min(2, Math.floor(total + 1e-7));
        efTickDebt = Math.max(0, total - steps);
        return steps;
      };
      if (typeof SceneManager.resume === 'function') {
        var origSceneResume = SceneManager.resume;
        SceneManager.resume = function() {
          efTickDebt = 0;
          efLastTickTime = null;
          return origSceneResume.apply(this, arguments);
        };
      }
    }
  });

  PMJS.plugins.onLoaded('FOSSIL', 'pmjs-elderfield.fossil-init', function() {
    if (!fossilTruncated || typeof Fossil === 'undefined') {
      console.warn('[elderfield-patch] FOSSIL loaded without bridge activation');
      return;
    }
    if (!Array.prototype.contains) {
      Array.prototype.contains = Array.prototype.includes;
    }
    if (!String.prototype.contains) {
      String.prototype.contains = String.prototype.includes;
    }

    Fossil.pluginNameList = (typeof $plugins !== 'undefined' && Array.isArray($plugins))
      ? $plugins.filter(function(p) { return p && p.status; }).map(function(p) { return p.name; })
      : [];

    var pmjsLoadScript = PluginManager.loadScript;

    if (typeof fossilStaticFixes === 'function') {
      evalGlobal(extractFunctionBody(fossilStaticFixes), 'fossilStaticFixes');
      globalThis.fossilStaticFixes = undefined;
    }
    if (typeof fossilDynamicFixes === 'function') {
      evalGlobal(extractFunctionBody(fossilDynamicFixes), 'fossilDynamicFixes');
      globalThis.fossilDynamicFixes = undefined;
    }
    globalThis.FossilReplacedMainJs = true;

    PluginManager.loadScript = function(filename) {
      var target = filename;
      var relPath = 'js/plugins/' + target + '.js';
      if (NativeHost.fs && typeof NativeHost.fs.exists === 'function') {
        if (!NativeHost.fs.exists(relPath)) {
          if (NativeHost.fs.exists(relPath + '.off')) {
            console.log('[elderfield-patch] Skipping plugin toggled off (.js.off): ' + target);
            return;
          }
          if (/\.js$/i.test(target) && NativeHost.fs.exists('js/plugins/' + target)) {
            target = target.slice(0, -3);
          }
        }
      }

      var spoof = Array.isArray(Fossil.versionSpoofPlugins) &&
        Fossil.versionSpoofPlugins.indexOf(target) >= 0;

      if (spoof && typeof Utils !== 'undefined' && Utils.FAKE_VERSION) {
        Utils.RPGMAKER_VERSION = Utils.FAKE_VERSION;
      }

      if (Array.isArray(Fossil.preList)) {
        for (var i = 0; i < Fossil.preList.length; i++) {
          var pre = Fossil.preList[i];
          if (pre && pre.pluginName === target && typeof pre.preFunction === 'function') {
            evalGlobal(extractFunctionBody(pre.preFunction), 'pre:' + target);
          }
        }
      }

      var result;
      try {
        result = pmjsLoadScript.call(this, target);
      } finally {
        if (Array.isArray(Fossil.postList)) {
          for (var j = 0; j < Fossil.postList.length; j++) {
            var post = Fossil.postList[j];
            if (post && post.pluginName === target && typeof post.postFunction === 'function') {
              evalGlobal(extractFunctionBody(post.postFunction), 'post:' + target);
            }
          }
        }
        if (spoof && typeof Utils !== 'undefined' && Utils.MZ_VERSION) {
          Utils.RPGMAKER_VERSION = Utils.MZ_VERSION;
        }
      }
      return result;
    };

    console.log('[elderfield-patch] FOSSIL bridge active (' +
      (Fossil.preList ? Fossil.preList.length : 0) + ' pre, ' +
      (Fossil.postList ? Fossil.postList.length : 0) + ' post, ' +
      (Fossil.versionSpoofPlugins ? Fossil.versionSpoofPlugins.length : 0) + ' spoof)');
  });

  PMJS.phases.on('afterGuestPlugins', 'pmjs-elderfield.fossil-final', function() {
    if (typeof Fossil !== 'undefined' && typeof Fossil.finalFixes === 'function') {
      evalGlobal(extractFunctionBody(Fossil.finalFixes), 'finalFixes');
      console.log('[elderfield-patch] FOSSIL finalFixes applied');
    }

    // -------------------------------------------------------------------------
    // 4. Tilemap Atlas Size Guard + O(1) Dirty-Cached Tilemap.Layer Contract
    // -------------------------------------------------------------------------
    var croppedTileCache = new WeakMap();
    function clampTileAtlasSource(source) {
      if (!source) return source;
      var w = source.width || 0;
      var h = source.height || 0;
      if (w <= 1024 && h <= 1024) return source;
      var cached = croppedTileCache.get(source);
      if (cached && cached._srcW === w && cached._srcH === h) return cached;
      var cw = Math.min(w, 1024);
      var ch = Math.min(h, 1024);
      var canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      var ctx = canvas.getContext('2d');
      ctx.drawImage(source, 0, 0, cw, ch, 0, 0, cw, ch);
      canvas._srcW = w;
      canvas._srcH = h;
      croppedTileCache.set(source, canvas);
      console.log('[elderfield-patch] Clamped oversized tileset atlas ' + w + 'x' + h + ' -> ' + cw + 'x' + ch);
      return canvas;
    }

    if (typeof Tilemap !== 'undefined' && Tilemap.Layer && Tilemap.Layer.prototype) {
      var origSetBitmaps = Tilemap.Layer.prototype.setBitmaps;
      Tilemap.Layer.prototype.setBitmaps = function(bitmaps) {
        var res = origSetBitmaps.call(this, bitmaps);
        if (Array.isArray(this._images)) {
          for (var i = 0; i < this._images.length; i++) {
            this._images[i] = clampTileAtlasSource(this._images[i]);
          }
        }
        this._efTileRev = (this._efTileRev || 0) + 1;
        return res;
      };

      var origClear = Tilemap.Layer.prototype.clear;
      Tilemap.Layer.prototype.clear = function() {
        this._efTileRev = (this._efTileRev || 0) + 1;
        return origClear.call(this);
      };

      var origAddRect = Tilemap.Layer.prototype.addRect;
      Tilemap.Layer.prototype.addRect = function() {
        this._efTileRev = (this._efTileRev || 0) + 1;
        return origAddRect.apply(this, arguments);
      };

      // Simple_AntiLag mutates layer._elements[i][coord] in-place inside _addAllSpots
      // for animated water/waterfall autotiles, then either calls _vertexBuffer.update()
      // or sets _needsVertexUpdate = true. Only bump _efTileRev on layers that actually changed.
      function watchLayerAnimUpdates(layer) {
        if (!layer || !layer._vertexBuffer || layer._vertexBuffer._efWatched) return;
        var vb = layer._vertexBuffer;
        if (typeof vb.update === 'function') {
          var origVbUpdate = vb.update;
          vb.update = function() {
            layer._efTileRev = (layer._efTileRev || 0) + 1;
            return origVbUpdate.apply(this, arguments);
          };
          vb._efWatched = true;
        }
      }
      if (Tilemap.prototype && typeof Tilemap.prototype._addAllSpots === 'function') {
        var origAddAllSpots = Tilemap.prototype._addAllSpots;
        Tilemap.prototype._addAllSpots = function() {
          var layers = [];
          var lo = this._lowerLayer && this._lowerLayer.children;
          var hi = this._upperLayer && this._upperLayer.children;
          if (lo) for (var i = 0; i < lo.length; i++) layers.push(lo[i]);
          if (hi) for (var j = 0; j < hi.length; j++) layers.push(hi[j]);
          var prevFlags = new Uint8Array(layers.length);
          for (var k = 0; k < layers.length; k++) {
            watchLayerAnimUpdates(layers[k]);
            prevFlags[k] = layers[k]._needsVertexUpdate ? 1 : 0;
          }
          var res = origAddAllSpots.apply(this, arguments);
          for (var m = 0; m < layers.length; m++) {
            if (!prevFlags[m] && layers[m]._needsVertexUpdate) {
              layers[m]._efTileRev = (layers[m]._efTileRev || 0) + 1;
            }
          }
          return res;
        };
      }

      if (globalThis.PMJS && PMJS.pixi5 && typeof PMJS.pixi5.registerRenderContract === 'function') {
        var pixi = PMJS.pixi5;
        var fastLayers = new WeakMap();
        var fastAtlases = new WeakMap();
        var defaultRenderer = {};
        var fastShadowCanvas = null;
        var fastFinalizer = new FinalizationRegistry(function(resource) {
          NativeHost.render.releaseTileLayer(resource.handle);
        });

        function releaseFastSlot(slot) {
          if (!slot) return;
          if (slot._pmjsOwnedTextureSource) { slot.src = ''; return; }
          if (typeof slot._releaseNativeCanvas === 'function') slot._releaseNativeCanvas();
        }
        function releaseFastAtlas(renderer) {
          var atlas = fastAtlases.get(renderer || defaultRenderer);
          if (!atlas) return;
          atlas.slots.forEach(releaseFastSlot);
          fastAtlases.delete(renderer || defaultRenderer);
        }
        function releaseFastLayer(layer) {
          var resource = fastLayers.get(layer);
          if (!resource) return;
          fastFinalizer.unregister(resource);
          NativeHost.render.releaseTileLayer(resource.handle);
          fastLayers.delete(layer);
        }

        function fastTileAtlas(layer, renderer) {
          renderer = renderer || defaultRenderer;
          var atlas = fastAtlases.get(renderer);
          if (!atlas) {
            atlas = { slots: [], rev: 1 };
            fastAtlases.set(renderer, atlas);
          }
          if (layer._needsTexturesUpdate) {
            var images = layer._images || [];
            for (var index = 0; index < images.length; index++) {
              var source = clampTileAtlasSource(images[index]);
              if (!source) continue;
              if (source.width > 1024 || source.height > 1024 || index >= 12) {
                pixi.rejectRender('render.tile-atlas-size', layer, 'unsupported atlas upload dimensions');
              }
              var native = pixi.nativeSource(source);
              var cacheable = source._nativeImage || typeof source.__pmjsContentRevision === 'number';
              var signature = native && (native.handle + ':' + source.__pmjsContentRevision + ':' +
                source.width + ':' + source.height);
              var previous = atlas.slots[index];
              if (cacheable && previous && previous.__pmjsTileUploadSignature === signature) continue;
              var view = source._nativeImage && NativeHost.images && NativeHost.images.tileSlot &&
                NativeHost.images.tileSlot(native.handle, 1024, 1024);
              var slot;
              if (view && typeof nativeImageFromResource === 'function') {
                slot = nativeImageFromResource(view);
              } else {
                slot = new CanvasElement();
                slot.width = slot.height = 1024;
                slot.getContext('2d').drawImage(source, 0, 0);
              }
              slot.__pmjsTileUploadSignature = signature;
              atlas.slots[index] = slot;
              atlas.rev++;
              if (previous) releaseFastSlot(previous);
            }
            layer._needsTexturesUpdate = false;
          }
          return atlas;
        }

        function fastTileLayer(layer, renderer) {
          var atlas = fastTileAtlas(layer, renderer);
          var elements = layer._elements;
          var len = elements ? elements.length : 0;
          if (!len) {
            releaseFastLayer(layer);
            return { kind: 0, resource: 0 };
          }
          var rev = layer._efTileRev || 0;
          var cached = fastLayers.get(layer);
          if (cached && cached.rev === rev && cached.atlasRev === atlas.rev &&
              cached.len === len && cached.renderer === (renderer || defaultRenderer)) {
            return { kind: 4, resource: cached.handle, nearest: true };
          }

          var shadowWidth = fastShadowCanvas ? fastShadowCanvas.width : 1;
          var shadowHeight = fastShadowCanvas ? fastShadowCanvas.height : 1;
          var hasShadow = false;
          for (var s = 0; s < len; s++) {
            var se = elements[s];
            if (se[0] >= 0) continue;
            hasShadow = true;
            var sw = Math.ceil(se[1] + se[5]);
            var sh = Math.ceil(se[2] + se[6]);
            if (sw > shadowWidth) shadowWidth = sw;
            if (sh > shadowHeight) shadowHeight = sh;
          }
          if (hasShadow && (!fastShadowCanvas || fastShadowCanvas.width < shadowWidth || fastShadowCanvas.height < shadowHeight)) {
            if (!fastShadowCanvas) fastShadowCanvas = new CanvasElement();
            fastShadowCanvas.width = shadowWidth;
            fastShadowCanvas.height = shadowHeight;
            var sctx = fastShadowCanvas.getContext('2d');
            sctx.fillStyle = 'rgba(0,0,0,0.5)';
            sctx.fillRect(0, 0, fastShadowCanvas.width, fastShadowCanvas.height);
          }

          var handles = [];
          var slotToTexIdx = new Int16Array(16);
          slotToTexIdx.fill(-1);
          var shadowTexIdx = -1;
          var points = new Float32Array(len * 9);
          var slots = atlas.slots;
          var p = 0;

          for (var i = 0; i < len; i++) {
            var el = elements[i];
            var setNum = el[0];
            var texIdx;
            if (setNum < 0) {
              if (shadowTexIdx < 0) {
                var sn = pixi.nativeSource(fastShadowCanvas);
                if (!sn) return { kind: 0, resource: 0 };
                shadowTexIdx = handles.length;
                handles.push(sn.handle);
              }
              texIdx = shadowTexIdx;
            } else {
              texIdx = setNum < 16 ? slotToTexIdx[setNum] : -1;
              if (texIdx < 0) {
                var src = slots[setNum];
                if (!src) {
                  src = slots[setNum] = new CanvasElement();
                  src.width = src.height = 1024;
                }
                var nat = pixi.nativeSource(src);
                if (!nat) return { kind: 0, resource: 0 };
                texIdx = handles.indexOf(nat.handle);
                if (texIdx < 0) {
                  texIdx = handles.length;
                  handles.push(nat.handle);
                }
                if (setNum < 16) slotToTexIdx[setNum] = texIdx;
              }
            }
            points[p] = el[1];
            points[p + 1] = el[2];
            points[p + 2] = el[3];
            points[p + 3] = el[4];
            points[p + 4] = el[5];
            points[p + 5] = el[6];
            points[p + 8] = texIdx;
            p += 9;
          }

          var handle = NativeHost.render.createTileLayer(points, handles);
          if (!handle) throw new Error('native MZ tile layer creation failed');
          releaseFastLayer(layer);
          var entry = { handle: handle, rev: rev, atlasRev: atlas.rev, len: len, renderer: renderer || defaultRenderer };
          fastLayers.set(layer, entry);
          fastFinalizer.register(layer, entry, entry);
          return { kind: 4, resource: handle, nearest: true };
        }

        var stockTileRender = Tilemap.Layer.prototype.render;
        var stockContainerRender = PIXI.Container.prototype.render;
        var stockContainerAdvanced = PIXI.Container.prototype.renderAdvanced;
        pixi.registerRenderContract(Tilemap.Layer.prototype, {
          encode: fastTileLayer,
          callsLeaf: false,
          releaseRenderer: releaseFastAtlas,
          children: function(layer) {
            return layer.render === stockTileRender ? [] : layer.children.map(function(node) {
              return { node: node };
            });
          },
          accept: function(node) {
            return node.render === stockTileRender ||
              (node.render === stockContainerRender && node._render === stockTileRender &&
               node.renderAdvanced === stockContainerAdvanced);
          }
        });
        var origTileDestroy = Tilemap.Layer.prototype.destroy;
        Tilemap.Layer.prototype.destroy = function() {
          releaseFastLayer(this);
          return origTileDestroy.apply(this, arguments);
        };
      }
    }

    // -------------------------------------------------------------------------
    // 5. PixiJS 5 WebGL BlendMode Normalization (fixes 529 map layers using blend=10)
    // -------------------------------------------------------------------------
    function normalizeWebGLBlendMode(mode) {
      var m = Number(mode) || 0;
      if (!Number.isInteger(m) || m < 0 || m > 3) return 0;
      return m;
    }
    if (typeof globalThis.Sprite_ParallaxDummy === 'function' &&
        globalThis.Sprite_ParallaxDummy.prototype.syncProperties) {
      var origSyncProps = globalThis.Sprite_ParallaxDummy.prototype.syncProperties;
      globalThis.Sprite_ParallaxDummy.prototype.syncProperties = function(config) {
        var r = origSyncProps.call(this, config);
        this.blendMode = normalizeWebGLBlendMode(this.blendMode);
        return r;
      };
    }
    if (typeof globalThis.Sprite_Layer === 'function' &&
        globalThis.Sprite_Layer.prototype.update) {
      var origLayerUpdate = globalThis.Sprite_Layer.prototype.update;
      globalThis.Sprite_Layer.prototype.update = function() {
        var r = origLayerUpdate.call(this);
        if (this.blendMode > 3 || this.blendMode < 0) {
          this.blendMode = normalizeWebGLBlendMode(this.blendMode);
        }
        return r;
      };
    }
    if (typeof Game_Map !== 'undefined' && Game_Map.prototype.layerConfig) {
      var origLayerConfig = Game_Map.prototype.layerConfig;
      Game_Map.prototype.layerConfig = function() {
        var cfg = origLayerConfig.call(this);
        if (cfg && typeof cfg === 'object') {
          var keys = Object.keys(cfg);
          if (cfg._efSanLen !== keys.length) {
            for (var i = 0; i < keys.length; i++) {
              var entry = cfg[keys[i]];
              if (entry && entry.blend !== undefined) {
                var b = Number(entry.blend) || 0;
                if (!Number.isInteger(b) || b < 0 || b > 3) entry.blend = 0;
              }
            }
            Object.defineProperty(cfg, '_efSanLen', { value: keys.length, writable: true, configurable: true, enumerable: false });
          }
        }
        return cfg;
      };
    }

    // -------------------------------------------------------------------------
    // 6. WindowLayer Contract (accepts VisuMZ_0_CoreEngine.render + restores occlusion)
    // -------------------------------------------------------------------------
    if (globalThis.PMJS && PMJS.pixi5 && typeof PMJS.pixi5.registerRenderContract === 'function' &&
        typeof WindowLayer !== 'undefined' && WindowLayer.prototype) {
      var pixi5 = PMJS.pixi5;
      var stockDrawShape = typeof Window !== 'undefined' && Window.prototype ? Window.prototype.drawShape : null;
      function subtractRect(rectangle, cut) {
        var left = Math.max(rectangle.x, cut.x);
        var top = Math.max(rectangle.y, cut.y);
        var right = Math.min(rectangle.x + rectangle.width, cut.x + cut.width);
        var bottom = Math.min(rectangle.y + rectangle.height, cut.y + cut.height);
        if (left >= right || top >= bottom) return [rectangle];
        var parts = [];
        if (top > rectangle.y) parts.push({ x: rectangle.x, y: rectangle.y, width: rectangle.width, height: top - rectangle.y });
        if (bottom < rectangle.y + rectangle.height) parts.push({ x: rectangle.x, y: bottom, width: rectangle.width, height: rectangle.y + rectangle.height - bottom });
        if (left > rectangle.x) parts.push({ x: rectangle.x, y: top, width: left - rectangle.x, height: bottom - top });
        if (right < rectangle.x + rectangle.width) parts.push({ x: right, y: top, width: rectangle.x + rectangle.width - right, height: bottom - top });
        return parts;
      }
      pixi5.registerRenderContract(WindowLayer.prototype, {
        callsLeaf: false,
        accept: function() { return true; },
        children: function(layer, viewport) {
          if (typeof layer.isMaskingEnabled === 'function' && !layer.isMaskingEnabled()) {
            return (layer.children || []).map(function(child) { return { node: child }; });
          }
          var matrix = layer.worldTransform;
          if (!viewport || matrix.b !== 0 || matrix.c !== 0) {
            pixi5.rejectRender('render.window-layer-transform', layer, 'requires an axis-aligned viewport');
          }
          var uncovered = [{ x: 0, y: 0, width: viewport.width, height: viewport.height }];
          var entries = [];
          var children = layer.children || [];
          for (var i = children.length - 1; i >= 0; i--) {
            var win = children[i];
            if (!win._isWindow || !win.visible || win.openness <= 0) continue;
            if (win._efSkipRender && win._efSkipRender()) continue;
            if (stockDrawShape && win.drawShape !== stockDrawShape) {
              pixi5.rejectRender('render.window-shape', win);
            }
            for (var u = 0; u < uncovered.length; u++) {
              entries.push({ node: win, clip: uncovered[u] });
            }
            var height = win.height * win.openness / 255;
            var x1 = matrix.a * win.x + matrix.tx;
            var y1 = matrix.d * (win.y + (win.height - height) / 2) + matrix.ty;
            var x2 = x1 + matrix.a * win.width;
            var y2 = y1 + matrix.d * height;
            var shape = {
              x: Math.min(x1, x2), y: Math.min(y1, y2),
              width: Math.abs(x2 - x1), height: Math.abs(y2 - y1)
            };
            var nextUncovered = [];
            for (var k = 0; k < uncovered.length; k++) {
              var subs = subtractRect(uncovered[k], shape);
              for (var s = 0; s < subs.length; s++) nextUncovered.push(subs[s]);
            }
            uncovered = nextUncovered;
          }
          for (var c = 0; c < children.length; c++) {
            if (!children[c]._isWindow) entries.push({ node: children[c] });
          }
          return entries;
        }
      });

      // -----------------------------------------------------------------------
      // 7. Empty non-ScreenSprite PIXI.Graphics fast no-op (avoids debug-overlay throws)
      // -----------------------------------------------------------------------
      if (typeof PIXI !== 'undefined' && PIXI.Graphics && PIXI.Graphics.prototype) {
        var screenCanvas = null;
        var gfxMethods = ['finishPoly', '_populateBatches', '_renderBatched',
          '_renderDirect', 'calculateVertices', 'calculateTints'].map(function(name) {
          return [name, PIXI.Graphics.prototype[name]];
        });
        var stockUpdBatches = PIXI.GraphicsGeometry && PIXI.GraphicsGeometry.prototype.updateBatches;
        pixi5.registerRenderContract(PIXI.Graphics.prototype, {
          encode: function(graphics) {
            var geom = graphics.geometry;
            var data = geom && geom.graphicsData;
            if (!data || !data.length) return { kind: 0, resource: 0 };
            var parent = graphics.parent;
            if (!(parent instanceof ScreenSprite) || parent._graphics !== graphics ||
                graphics.shader || graphics.pluginName !== 'batch' ||
                geom.updateBatches !== stockUpdBatches ||
                gfxMethods.some(function(entry) { return graphics[entry[0]] !== entry[1]; })) {
              pixi5.rejectRender('render.screen-graphics', graphics);
            }
            graphics.finishPoly();
            data = geom.graphicsData;
            if (!data.length) return { kind: 0, resource: 0 };
            var rectangle = data[0], shape = rectangle.shape, fill = rectangle.fillStyle;
            if (data.length !== 1 || shape.type !== PIXI.SHAPES.RECT ||
                rectangle.holes.length || rectangle.matrix || rectangle.lineStyle.visible ||
                fill.texture !== PIXI.Texture.WHITE || fill.matrix) {
              pixi5.rejectRender('render.screen-graphics-shape', graphics);
            }
            if (!fill.visible) return { kind: 0, resource: 0 };
            if (!screenCanvas) {
              screenCanvas = new CanvasElement();
              screenCanvas.width = screenCanvas.height = 1;
              var context = screenCanvas.getContext('2d');
              context.fillStyle = '#ffffff';
              context.fillRect(0, 0, 1, 1);
            }
            var matrix = graphics.worldTransform;
            var vertices = new Float32Array(8);
            var points = [shape.x, shape.y, shape.x + shape.width, shape.y,
              shape.x + shape.width, shape.y + shape.height, shape.x, shape.y + shape.height];
            for (var corner = 0; corner < 4; corner++) {
              var x = points[corner * 2], y = points[corner * 2 + 1];
              vertices[corner * 2] = matrix.a * x + matrix.c * y + matrix.tx;
              vertices[corner * 2 + 1] = matrix.b * x + matrix.d * y + matrix.ty;
            }
            var tint = 0;
            [16, 8, 0].forEach(function(shift) {
              tint |= Math.floor(((graphics.tint >> shift) & 255) / 255 *
                ((fill.color >> shift) & 255) / 255 * 255) << shift;
            });
            return {
              kind: 1,
              resource: pixi5.nativeSource(screenCanvas).handle,
              tint: tint,
              alphaMultiplier: fill.alpha,
              sprite: {
                vertices: vertices,
                texture: {
                  baseTexture: { resolution: 1, scaleMode: PIXI.SCALE_MODES.NEAREST },
                  frame: { x: 0, y: 0, width: 1, height: 1 },
                  orig: { width: shape.width, height: shape.height }
                }
              }
            };
          }
        });
      }
    }

    // -------------------------------------------------------------------------
    // 8. Core Tick & Scene-Tree Performance Optimizations (zero visual degradation)
    // -------------------------------------------------------------------------
    // 8a. Cache bound comparator in Tilemap._sortChildren (avoids per-frame bind())
    if (typeof Tilemap !== 'undefined' && Tilemap.prototype && Tilemap.prototype._sortChildren) {
      Tilemap.prototype._sortChildren = function() {
        var ch = this.children;
        if (!ch || ch.length <= 1) return;
        if (!this._efBoundCmp || this._efCmpFn !== this._compareChildOrder) {
          this._efCmpFn = this._compareChildOrder;
          this._efBoundCmp = this._compareChildOrder.bind(this);
        }
        ch.sort(this._efBoundCmp);
      };
    }

    // 8b. Skip redundant Window.updateTransform recursion when closed/hidden
    if (typeof Window !== 'undefined' && Window.prototype && Window.prototype.updateTransform) {
      var origWinUpdateTransform = Window.prototype.updateTransform;
      Window.prototype.updateTransform = function() {
        if (!this.visible) {
          this._efClosedTx = false;
          return;
        }
        if (this._openness <= 0) {
          if (this._efClosedTx) return;
          origWinUpdateTransform.call(this);
          this._efClosedTx = true;
          return;
        }
        this._efClosedTx = false;
        origWinUpdateTransform.call(this);
      };
    }

    // 8b2. Skip PIXI.Container.updateTransform recursion on invisible subtrees
    if (typeof PIXI !== 'undefined' && PIXI.Container && PIXI.Container.prototype &&
        PIXI.Container.prototype.updateTransform) {
      var origContainerUpdateTx = PIXI.Container.prototype.updateTransform;
      PIXI.Container.prototype.updateTransform = function() {
        if (!this.visible) return;
        return origContainerUpdateTx.call(this);
      };
    }

    // 8b3. Fast-exit FilterControllerMZ.updateTKMfilters when no filters are active
    if (typeof Scene_Map !== 'undefined' && Scene_Map.prototype &&
        typeof Scene_Map.prototype.updateTKMfilters === 'function') {
      var origUpdateTkm = Scene_Map.prototype.updateTKMfilters;
      Scene_Map.prototype.updateTKMfilters = function() {
        var tkm = this._TKMFilters;
        var arr = typeof $gameMap !== 'undefined' && $gameMap && $gameMap._filterConArr;
        if ((!tkm || tkm.length === 0) && (!arr || arr.length === 0)) return;
        return origUpdateTkm.apply(this, arguments);
      };
    }

    // 8c. Fast-path empty Sprite_Picture slots (95-100 empty slots on map)
    if (typeof Sprite_Picture !== 'undefined' && Sprite_Picture.prototype) {
      var origPicUpdate = Sprite_Picture.prototype.update;
      Sprite_Picture.prototype.update = function() {
        if (!this.visible && !this._pictureName && !this.bitmap && !this._picData && !this.picture()) {
          return;
        }
        return origPicUpdate.call(this);
      };
      var origPicUpdateTx = Sprite_Picture.prototype.updateTransform;
      Sprite_Picture.prototype.updateTransform = function() {
        if (!this.visible) return;
        return origPicUpdateTx.call(this);
      };
    }

    // 8c2. Skip closed & inactive Window_Base / Window_Selectable plugin wrappers
    if (typeof Window_Base !== 'undefined' && Window_Base.prototype && Window_Base.prototype.update) {
      var origWinBaseUpd = Window_Base.prototype.update;
      Window_Base.prototype.update = function() {
        if (this._openness <= 0 && !this._opening && !this._closing && !this.active && !this._moveDuration) {
          return;
        }
        return origWinBaseUpd.apply(this, arguments);
      };
    }
    if (typeof Window_Selectable !== 'undefined' && Window_Selectable.prototype && Window_Selectable.prototype.update) {
      var origWinSelUpd = Window_Selectable.prototype.update;
      Window_Selectable.prototype.update = function() {
        if (this._openness <= 0 && !this._opening && !this._closing && !this.active && !this._moveDuration) {
          return;
        }
        return origWinSelUpd.apply(this, arguments);
      };
    }

    // 8c3. Skip Window_FrontviewUiMapBattleStatus when ShowUiOnMap is off (saves 84 hidden
    // nodes & ~2.5ms/tick + ~1.9ms/frame in pixi). Auto-re-enables if toggled on or popups spawn.
    if (typeof Window_FrontviewUiMapBattleStatus !== 'undefined' &&
        Window_FrontviewUiMapBattleStatus.prototype) {
      function isFvMapUiIdle(win) {
        if (!win) return false;
        if (typeof $gameSystem !== 'undefined' && $gameSystem &&
            typeof $gameSystem.isFrontviewBattleUiMapVisible === 'function' &&
            $gameSystem.isFrontviewBattleUiMapVisible()) {
          return false;
        }
        if (win._damageSprites && win._damageSprites.length > 0) return false;
        return true;
      }
      Window_FrontviewUiMapBattleStatus.prototype._efSkipRender = function() {
        return isFvMapUiIdle(this);
      };
      var origFvMapUpd = Window_FrontviewUiMapBattleStatus.prototype.update;
      if (typeof origFvMapUpd === 'function') {
        Window_FrontviewUiMapBattleStatus.prototype.update = function() {
          if (isFvMapUiIdle(this)) {
            if (!this._efFvSynced) {
              this._efFvSynced = true;
              return origFvMapUpd.apply(this, arguments);
            }
            return;
          }
          this._efFvSynced = false;
          return origFvMapUpd.apply(this, arguments);
        };
      }
      var origFvMapTx = Window_FrontviewUiMapBattleStatus.prototype.updateTransform;
      if (typeof origFvMapTx === 'function') {
        Window_FrontviewUiMapBattleStatus.prototype.updateTransform = function() {
          if (isFvMapUiIdle(this)) {
            if (!this._efFvTxSynced) {
              this._efFvTxSynced = true;
              return origFvMapTx.call(this);
            }
            return;
          }
          this._efFvTxSynced = false;
          return origFvMapTx.call(this);
        };
      }
    }

    // 8c4. Skip faded-out Window_MapName (36 invisible child nodes when _showCount <= 0)
    if (typeof Window_MapName !== 'undefined' && Window_MapName.prototype) {
      function isMapNameIdle(win) {
        return win._showCount <= 0 && win.contentsOpacity <= 0 && win.opacity <= 0;
      }
      Window_MapName.prototype._efSkipRender = function() {
        return isMapNameIdle(this);
      };
      var origMapNameUpd = Window_MapName.prototype.update;
      if (typeof origMapNameUpd === 'function') {
        Window_MapName.prototype.update = function() {
          if (isMapNameIdle(this)) return;
          return origMapNameUpd.apply(this, arguments);
        };
      }
      var origMapNameTx = Window_MapName.prototype.updateTransform;
      if (typeof origMapNameTx === 'function') {
        Window_MapName.prototype.updateTransform = function() {
          if (isMapNameIdle(this)) {
            if (!this._efMnTxSynced) {
              this._efMnTxSynced = true;
              return origMapNameTx.call(this);
            }
            return;
          }
          this._efMnTxSynced = false;
          return origMapNameTx.call(this);
        };
      }
    }

    // 8c5. Fast-path closed Window_EventItemStorageToggle & hidden Sprite_Button
    if (typeof Window_EventItemStorageToggle !== 'undefined' &&
        Window_EventItemStorageToggle.prototype &&
        Window_EventItemStorageToggle.prototype.update) {
      var origToggleUpd = Window_EventItemStorageToggle.prototype.update;
      Window_EventItemStorageToggle.prototype.update = function() {
        if (this._openness <= 0 && !this._opening && !this._closing && !this.active) return;
        return origToggleUpd.apply(this, arguments);
      };
    }
    if (typeof Sprite_Button !== 'undefined' && Sprite_Button.prototype &&
        Sprite_Button.prototype.update) {
      var origBtnUpd = Sprite_Button.prototype.update;
      Sprite_Button.prototype.update = function() {
        if (!this.visible) return;
        return origBtnUpd.apply(this, arguments);
      };
    }

    // 8d. Strip neutral & unsupported custom WebGL filters temporarily during
    // pmjsPixi5RenderScene so scene.js avoids full-tree needsFilterTarget() scans.
    if (typeof globalThis.pmjsPixi5RenderScene === 'function') {
      var NativeColorFilter = typeof ColorFilter === 'function' ? ColorFilter : null;
      var NativeBlurFilter = typeof PIXI !== 'undefined' && PIXI.filters && PIXI.filters.BlurFilter;
      var NativeAlphaFilter = typeof PIXI !== 'undefined' && PIXI.filters && PIXI.filters.AlphaFilter;
      function isNativeActiveFilter(f) {
        if (!f || f.enabled === false) return false;
        var bm = Number(f.blendMode) || 0;
        var nonNormalBlend = Number.isInteger(bm) && bm > 0 && bm <= 3;
        if (NativeColorFilter && f.constructor === NativeColorFilter) {
          if (nonNormalBlend) return true;
          var u = f.uniforms;
          if (!u) return true;
          if ((u.hue % 360) !== 0 || u.brightness !== 255) return true;
          var b = u.blendColor;
          if (b && b[3] !== 0) return true;
          var t = u.colorTone;
          if (t && (t[0] !== 0 || t[1] !== 0 || t[2] !== 0 || t[3] !== 0)) return true;
          return false;
        }
        if (NativeBlurFilter && f.constructor === NativeBlurFilter) {
          return nonNormalBlend || f.blur !== 0;
        }
        if (NativeAlphaFilter && f.constructor === NativeAlphaFilter) {
          return nonNormalBlend || f.alpha !== 1;
        }
        if (f.uniforms && f.uniforms.uCenter && typeof f.uniforms.uStrength === 'number') {
          return nonNormalBlend || f.uniforms.uStrength !== 0;
        }
        return false;
      }
      var savedFilterNodes = [];
      var savedFilterArrays = [];
      function pruneNodeFilters(node) {
        if (!node) return;
        var filters = node.filters;
        if (!Array.isArray(filters) || filters.length === 0) return;
        var keep = null;
        var changed = false;
        for (var i = 0; i < filters.length; i++) {
          var f = filters[i];
          if (isNativeActiveFilter(f)) {
            if (keep) keep.push(f);
          } else {
            if (!changed) {
              changed = true;
              keep = i > 0 ? filters.slice(0, i) : [];
            }
          }
        }
        if (changed) {
          savedFilterNodes.push(node);
          savedFilterArrays.push(filters);
          node.filters = (keep && keep.length > 0) ? keep : null;
        }
      }
      var origRenderSceneFilterPrune = globalThis.pmjsPixi5RenderScene;
      globalThis.pmjsPixi5RenderScene = function(stage) {
        var baseLen = savedFilterNodes.length;
        if (stage) {
          pruneNodeFilters(stage);
          var ss = stage._spriteset;
          if (ss) {
            pruneNodeFilters(ss);
            if (ss._baseSprite) pruneNodeFilters(ss._baseSprite);
            if (ss._tilemap) pruneNodeFilters(ss._tilemap);
          }
          if (stage._windowLayer) pruneNodeFilters(stage._windowLayer);
        }
        try {
          return origRenderSceneFilterPrune.apply(this, arguments);
        } finally {
          for (var i = savedFilterNodes.length - 1; i >= baseLen; i--) {
            savedFilterNodes[i].filters = savedFilterArrays[i];
          }
          savedFilterNodes.length = baseLen;
          savedFilterArrays.length = baseLen;
        }
      };
    }

    // -------------------------------------------------------------------------
    // 9. Neutral fallback filter encoder for unsupported custom WebGL filters
    //    (runs AFTER pmjs's ColorFilter / BlurFilter / AlphaFilter / ZoomBlurFilter)
    // -------------------------------------------------------------------------
    if (typeof globalThis.pmjsPixi5RegisterFilterEncoder === 'function') {
      globalThis.pmjsPixi5RegisterFilterEncoder(function(filter) {
        if (filter && typeof filter.blendMode === 'number' &&
            (!Number.isInteger(filter.blendMode) || filter.blendMode < 0 || filter.blendMode > 3)) {
          filter.blendMode = 0;
        }
        return { kind: 20, parameters: [1], neutral: true };
      });
    }
  });
})();
