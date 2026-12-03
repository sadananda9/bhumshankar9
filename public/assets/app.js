/*
 * BHUMSHANKAR PAHADI ORGANIK — storefront behaviour
 * Vanilla ES2020, no third-party scripts. Progressive: every page works
 * without JavaScript except the cart, which degrades to an explanatory panel.
 */
(function () {
  'use strict';

  var PRODUCTS = window.BPO_PRODUCTS || [];
  var CATEGORIES = window.BPO_CATEGORIES || [];
  var CART_KEY = 'bpo.cart.v1';
  var CHECKOUT_KEY = 'bpo.checkout.v1';
  var RULES = window.BPO_RULES || {};
  var DELIVERY_FEE = Number.isFinite(RULES.deliveryFee) ? RULES.deliveryFee : 8000;
  var FREE_DELIVERY_OVER = Number.isFinite(RULES.freeDeliveryOver) ? RULES.freeDeliveryOver : 150000;

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function productById(id) {
    for (var i = 0; i < PRODUCTS.length; i += 1) {
      if (PRODUCTS[i].id === id) return PRODUCTS[i];
    }
    return null;
  }

  function categoryLabel(id) {
    for (var i = 0; i < CATEGORIES.length; i += 1) {
      if (CATEGORIES[i].id === id) return CATEGORIES[i].label;
    }
    return 'Pantry';
  }

  function money(paisa) {
    var value = (paisa / 100).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    return 'Rs. ' + value;
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  /* ---------- Responsive photos ----------
     Every photo ships a WebP ladder (scripts/build-images.mjs). The browser
     downloads the width it needs instead of a 1024px original in a 250px box.
     `src` stays the JPEG, so browsers without srcset still get a picture. */

  var CARD_WIDTHS = [240, 320, 480, 720];
  var LARGE_WIDTHS = [320, 480, 720, 1000];

  function photoSet(name, widths) {
    var base = String(name).replace(/\.[^.]+$/, '');
    return widths.map(function (w) {
      return '/assets/img/' + base + '-' + w + '.webp ' + w + 'w';
    }).join(', ');
  }

  function photo(name, sizes, widths) {
    return ' src="/assets/img/' + esc(name) + '"' +
      ' srcset="' + photoSet(name, widths || CARD_WIDTHS) + '"' +
      ' sizes="' + esc(sizes) + '"';
  }

  /* ---------- Cart state (localStorage with in-memory fallback) ---------- */

  var memoryCart = {};
  var memoryCheckoutRef = '';
  var checkoutRef = '';
  try { checkoutRef = window.sessionStorage.getItem(CHECKOUT_KEY) || ''; } catch (err) { checkoutRef = memoryCheckoutRef; }

  function setCheckoutRef(value) {
    checkoutRef = value;
    memoryCheckoutRef = value;
    try {
      if (value) window.sessionStorage.setItem(CHECKOUT_KEY, value);
      else window.sessionStorage.removeItem(CHECKOUT_KEY);
    } catch (err) { /* private mode: keep it in memory only */ }
  }

  function readCart() {
    try {
      var raw = window.localStorage.getItem(CART_KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      var clean = {};
      Object.keys(parsed).forEach(function (id) {
        var qty = parseInt(parsed[id], 10);
        if (productById(id) && qty > 0) clean[id] = Math.min(qty, 99);
      });
      return clean;
    } catch (err) {
      return Object.assign({}, memoryCart);
    }
  }

  function writeCart(cart) {
    setCheckoutRef('');
    memoryCart = Object.assign({}, cart);
    try {
      window.localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch (err) {
      /* storage unavailable — in-memory cart still works for this view */
    }
  }

  function cartEntries(cart) {
    return Object.keys(cart).map(function (id) {
      return { product: productById(id), qty: cart[id] };
    }).filter(function (line) { return line.product; });
  }

  function cartCount(cart) {
    return cartEntries(cart).reduce(function (sum, line) { return sum + line.qty; }, 0);
  }

  function cartSubtotal(cart) {
    return cartEntries(cart).reduce(function (sum, line) {
      return sum + line.product.price * line.qty;
    }, 0);
  }

  function deliveryFee(subtotal) {
    if (subtotal <= 0 || subtotal >= FREE_DELIVERY_OVER) return 0;
    return DELIVERY_FEE;
  }

  function addToCart(id, qty) {
    var product = productById(id);
    if (!product) return;
    var cart = readCart();
    cart[id] = Math.min((cart[id] || 0) + (qty || 1), 99);
    writeCart(cart);
    syncCartCount();
    showToast(product.name + ' added to your basket.', '/cart', 'View basket');
  }

  function syncCartCount() {
    var count = cartCount(readCart());
    $$('[data-cart-count]').forEach(function (node) {
      node.textContent = String(count);
      if (count > 0) node.removeAttribute('hidden');
      else node.setAttribute('hidden', '');
    });
  }

  /* ---------- Toast ---------- */

  var toastRegion = null;
  function showToast(message, href, linkLabel) {
    if (!toastRegion) {
      toastRegion = document.createElement('div');
      toastRegion.className = 'toast-region';
      toastRegion.setAttribute('role', 'status');
      toastRegion.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastRegion);
    }
    var toast = document.createElement('div');
    toast.className = 'toast';
    var text = document.createElement('span');
    text.textContent = message;
    toast.appendChild(text);
    if (href && linkLabel) {
      var link = document.createElement('a');
      link.href = href;
      link.textContent = linkLabel;
      toast.appendChild(link);
    }
    toastRegion.appendChild(toast);
    window.setTimeout(function () {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 3600);
  }

  /* ---------- Shared markup ---------- */

  function productCard(product) {
    return '' +
      '<article class="product-card reveal">' +
        '<a class="product-card__media" href="/product?id=' + encodeURIComponent(product.id) + '" tabindex="-1" aria-hidden="true">' +
          '<img' + photo(product.image, '(max-width: 560px) 44vw, (max-width: 900px) 30vw, 260px') + ' alt="" width="1024" height="1024" loading="lazy" decoding="async">' +
          (product.badge ? '<span class="product-card__badge">' + esc(product.badge) + '</span>' : '') +
        '</a>' +
        '<div class="product-card__body">' +
          '<p class="product-card__cat">' + esc(categoryLabel(product.category)) + '</p>' +
          '<h3 class="product-card__name"><a href="/product?id=' + encodeURIComponent(product.id) + '">' + esc(product.name) + '</a></h3>' +
          '<p class="product-card__unit">' + esc(product.unit) + ' &middot; ' + esc(product.origin) + '</p>' +
          '<div class="product-card__foot">' +
            '<span class="price">' + money(product.price) + '</span>' +
            '<button class="btn btn-add" type="button" data-add="' + esc(product.id) + '" aria-label="Add ' + esc(product.name) + ' to basket">Add</button>' +
          '</div>' +
        '</div>' +
      '</article>';
  }

  /* ---------- Home page ---------- */

  function initHome() {
    var featured = $('#featured-grid');
    if (featured) {
      featured.innerHTML = PRODUCTS.filter(function (p) { return p.featured; }).map(productCard).join('');
      armReveals(featured);
    }
    var ring = $('#showcase-ring');
    if (ring) {
      ring.innerHTML = PRODUCTS.slice(0, 6).map(function (product, index) {
        return '' +
          '<figure class="showcase__card showcase__card--' + (index + 1) + '">' +
            '<img' + photo(product.image, '(max-width: 720px) 172px, 246px') + ' alt="" width="440" height="440" loading="lazy" decoding="async">' +
            '<figcaption>' +
              '<strong>' + esc(product.name) + '</strong>' +
              '<span>' + esc(product.origin || '') + (product.altitude ? ' &middot; ' + esc(product.altitude) : '') + '</span>' +
              '<span class="showcase__price">' + money(product.price) + ' &middot; ' + esc(product.unit) + '</span>' +
            '</figcaption>' +
          '</figure>';
      }).join('');
      initShowcaseMotion();
      initShowcaseTilt();
    }

    var cats = $('#category-grid');
    if (cats) {
      cats.innerHTML = CATEGORIES.map(function (cat) {
        return '' +
          '<a class="cat-tile reveal" href="/shop?category=' + encodeURIComponent(cat.id) + '">' +
            '<img' + photo(cat.image, '(max-width: 620px) 88vw, (max-width: 1000px) 44vw, 240px') + ' alt="' + esc(cat.label) + ' from Bhumshankar Pahadi Organik" width="1024" height="1024" loading="lazy" decoding="async">' +
            '<span class="cat-tile__body"><strong>' + esc(cat.label) + '</strong><span>' + esc(cat.blurb) + '</span></span>' +
          '</a>';
      }).join('');
      armReveals(cats);
    }
  }

  /* The turntable is the only animation that never stops, so it is the main
     tax on a mid-range phone. It spins only while it is on screen and the tab
     is in front. On a data-saving or slow connection, or a low-memory device,
     it never spins at all: the same six cards are laid out flat instead. */
  function initShowcaseMotion() {
    var showcase = $('.showcase');
    var stage = $('#showcase-stage');
    if (!showcase || !stage) return;

    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    var slow = Boolean(conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || '') || conn.effectiveType === '3g'));
    var lean = (navigator.deviceMemory && navigator.deviceMemory <= 2) ||
      (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 2);

    if (reduce || slow || lean) {
      showcase.classList.add('showcase--flat');
      /* Flat cards are small grid tiles, not a 246px turntable — ask for the
         size that actually gets painted so a 2G visitor is not sending 720px
         files down the line. */
      $$('.showcase__card img').forEach(function (img) {
        img.sizes = '(max-width: 620px) 45vw, 240px';
      });
      return;
    }

    var live = false;
    function setLive(next) {
      if (next === live) return;
      live = next;
      stage.classList.toggle('is-live', next);
    }

    function onScreen() {
      var rect = stage.getBoundingClientRect();
      return rect.bottom > -120 && rect.top < window.innerHeight + 120;
    }

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          setLive(entry.isIntersecting && !document.hidden);
        });
      }, { rootMargin: '120px 0px', threshold: 0.04 }).observe(stage);
    } else {
      setLive(true);
    }

    document.addEventListener('visibilitychange', function () {
      setLive(!document.hidden && onScreen());
    });
  }

  /* Gentle parallax on the 3D showcase. Pointer-driven, transform-only, and
     skipped entirely for touch, reduced-motion and no-JS visitors. */
  function initShowcaseTilt() {
    var stage = $('#showcase-stage');
    if (!stage || !window.matchMedia) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var showcase = $('.showcase');
    if (showcase && showcase.classList.contains('showcase--flat')) return;

    var frame = 0;
    function move(event) {
      if (frame) return;
      frame = window.requestAnimationFrame(function () {
        frame = 0;
        var rect = stage.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        var nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1));
        var ny = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1));
        stage.style.setProperty('--tilt-y', (nx * 9).toFixed(2) + 'deg');
        stage.style.setProperty('--tilt-x', (ny * -6).toFixed(2) + 'deg');
      });
    }

    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerleave', function () {
      stage.style.removeProperty('--tilt-y');
      stage.style.removeProperty('--tilt-x');
    });
  }

  /* ---------- Shop page ---------- */

  function initShop() {
    var grid = $('#shop-grid');
    if (!grid) return;

    var params = new URLSearchParams(window.location.search);
    var state = {
      q: (params.get('q') || '').trim(),
      category: params.get('category') || 'all',
      sort: params.get('sort') || 'featured'
    };
    if (state.category !== 'all' && !CATEGORIES.some(function (c) { return c.id === state.category; })) {
      state.category = 'all';
    }

    var search = $('#shop-search');
    var sort = $('#shop-sort');
    var countNode = $('#shop-count');
    var chips = $$('[data-category]');
    var empty = $('#shop-empty');

    if (search) search.value = state.q;
    if (sort) sort.value = state.sort;

    function syncUrl() {
      var next = new URLSearchParams();
      if (state.q) next.set('q', state.q);
      if (state.category !== 'all') next.set('category', state.category);
      if (state.sort !== 'featured') next.set('sort', state.sort);
      var query = next.toString();
      window.history.replaceState(null, '', query ? '/shop?' + query : '/shop');
    }

    function apply() {
      var items = PRODUCTS.slice();
      if (state.category !== 'all') {
        items = items.filter(function (p) { return p.category === state.category; });
      }
      if (state.q) {
        var needle = state.q.toLowerCase();
        items = items.filter(function (p) {
          return (p.name + ' ' + p.short + ' ' + p.origin + ' ' + categoryLabel(p.category))
            .toLowerCase().indexOf(needle) !== -1;
        });
      }
      if (state.sort === 'price-asc') items.sort(function (a, b) { return a.price - b.price; });
      else if (state.sort === 'price-desc') items.sort(function (a, b) { return b.price - a.price; });
      else if (state.sort === 'name') items.sort(function (a, b) { return a.name.localeCompare(b.name); });

      grid.innerHTML = items.map(productCard).join('');
      armReveals(grid);
      if (countNode) {
        countNode.textContent = items.length === 0
          ? 'No products match this filter'
          : items.length + (items.length === 1 ? ' product' : ' products');
      }
      if (empty) empty.hidden = items.length !== 0;

      chips.forEach(function (chip) {
        var active = chip.getAttribute('data-category') === state.category;
        chip.classList.toggle('is-active', active);
        chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      syncUrl();
    }

    chips.forEach(function (chip) {
      chip.addEventListener('click', function () {
        state.category = chip.getAttribute('data-category');
        apply();
      });
    });

    if (search) {
      var timer = 0;
      search.addEventListener('input', function () {
        window.clearTimeout(timer);
        timer = window.setTimeout(function () {
          state.q = search.value.trim();
          apply();
        }, 140);
      });
    }

    if (sort) {
      sort.addEventListener('change', function () {
        state.sort = sort.value;
        apply();
      });
    }

    $$('[data-clear-filters]').forEach(function (button) {
      button.addEventListener('click', function () {
        state.q = '';
        state.category = 'all';
        state.sort = 'featured';
        if (search) search.value = '';
        if (sort) sort.value = 'featured';
        apply();
      });
    });

    apply();
  }

  /* ---------- Product detail page ---------- */

  function initProduct() {
    var root = $('#pdp');
    if (!root) return;
    var id = new URLSearchParams(window.location.search).get('id') || '';
    var product = productById(id);

    function setMeta(selector, value) {
      var el = document.querySelector(selector);
      if (el) el.setAttribute('content', value);
    }

    if (!product) {
      /* Invalid product ID: treat as a soft 404 so it is not indexed
         (RA-06). Keep the 200 so the page still renders a friendly state,
         but tell crawlers not to index it. */
      var noindex = document.querySelector('meta[name="robots"]');
      if (!noindex) {
        noindex = document.createElement('meta');
        noindex.name = 'robots';
        document.head.appendChild(noindex);
      }
      noindex.setAttribute('content', 'noindex, nofollow');
      document.title = 'Product not found — Bhumshankar Pahadi Organik';
      setMeta('meta[name="description"]', 'This product is no longer available.');
      setMeta('meta[property="og:title"]', 'Product not found — Bhumshankar Pahadi Organik');
      setMeta('meta[property="og:description"]', 'This product is no longer available.');
      root.innerHTML = '' +
        '<div class="empty-state span-all">' +
          '<h2>We could not find that product</h2>' +
          '<p>It may have sold out or moved. The full seasonal catalogue is a click away.</p>' +
          '<a class="btn btn-primary" href="/shop">Browse the shop</a>' +
        '</div>';
      return;
    }

    document.title = product.name + ' — Bhumshankar Pahadi Organik';
    setMeta('meta[name="description"]', product.short);
    setMeta('link[rel="canonical"]', '/product?id=' + encodeURIComponent(id));
    setMeta('meta[property="og:type"]', 'product');
    setMeta('meta[property="og:title"]', product.name + ' — Bhumshankar Pahadi Organik');
    setMeta('meta[property="og:description"]', product.short);
    setMeta('meta[property="og:image"]', '/assets/img/' + product.image);
    setMeta('meta[property="og:url"]', '/product?id=' + encodeURIComponent(id));
    setMeta('meta[name="twitter:card"]', 'summary_large_image');

    $('#pdp-crumb').textContent = product.name;
    var pdpImage = $('#pdp-image');
    pdpImage.src = '/assets/img/' + product.image;
    pdpImage.srcset = photoSet(product.image, LARGE_WIDTHS);
    pdpImage.sizes = '(max-width: 900px) 92vw, 560px';
    pdpImage.alt = product.name + ' — ' + product.unit;
    $('#pdp-category').textContent = categoryLabel(product.category);
    $('#pdp-name').textContent = product.name;
    $('#pdp-price').textContent = money(product.price);
    $('#pdp-unit').textContent = product.unit;
    $('#pdp-origin').textContent = product.origin + ' · ' + product.altitude;
    $('#pdp-short').textContent = product.short;
    $('#pdp-description').textContent = product.description;
    $('#pdp-notes').innerHTML = product.notes.map(function (note) {
      return '<li><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg><span>' + esc(note) + '</span></li>';
    }).join('');

    var qtyOutput = $('#pdp-qty');
    var qty = 1;
    function renderQty() {
      qtyOutput.textContent = String(qty);
      $('#pdp-inc').setAttribute('aria-disabled', qty >= 99 ? 'true' : 'false');
      $('#pdp-dec').setAttribute('aria-disabled', qty <= 1 ? 'true' : 'false');
    }
    $('#pdp-inc').addEventListener('click', function () { qty = Math.min(qty + 1, 99); renderQty(); });
    $('#pdp-dec').addEventListener('click', function () { qty = Math.max(qty - 1, 1); renderQty(); });
    renderQty();

    $('#pdp-add').addEventListener('click', function () {
      addToCart(product.id, qty);
    });

    var related = PRODUCTS.filter(function (p) {
      return p.id !== product.id && p.category === product.category;
    });
    if (related.length < 3) {
      PRODUCTS.forEach(function (p) {
        if (p.id !== product.id && related.indexOf(p) === -1 && related.length < 4) related.push(p);
      });
    }
    var relatedGrid = $('#related-grid');
    if (relatedGrid) {
      relatedGrid.innerHTML = related.slice(0, 4).map(productCard).join('');
      armReveals(relatedGrid);
    }
  }

  /* ---------- Cart + checkout page ---------- */

  function initCart() {
    var root = $('#cart-root');
    if (!root) return;

    var emptyPanel = $('#cart-empty');
    var body = $('#cart-body');
    var linesNode = $('#cart-lines');
    var form = $('#checkout-form');
    var confirmation = $('#order-confirmation');

    function render() {
      var cart = readCart();
      var entries = cartEntries(cart);
      var subtotal = cartSubtotal(cart);
      var fee = deliveryFee(subtotal);
      syncCartCount();

      if (entries.length === 0) {
        emptyPanel.hidden = false;
        body.hidden = true;
        if (confirmation.hidden) {
          /* keep the empty state visible */
        }
        return;
      }
      emptyPanel.hidden = true;
      body.hidden = false;

      linesNode.innerHTML = entries.map(function (line) {
        var p = line.product;
        return '' +
          '<li class="cart-line">' +
            '<img' + photo(p.image, '76px', [240]) + ' alt="" width="76" height="76" loading="lazy" decoding="async">' +
            '<div class="cart-line__info">' +
              '<a href="/product?id=' + encodeURIComponent(p.id) + '">' + esc(p.name) + '</a>' +
              '<p class="cart-line__unit">' + esc(p.unit) + ' &middot; ' + money(p.price) + ' each</p>' +
            '</div>' +
            '<p class="cart-line__total">' + money(p.price * line.qty) + '</p>' +
            '<div class="cart-line__side">' +
              '<div class="qty">' +
                '<button type="button" data-dec="' + esc(p.id) + '" aria-label="Decrease quantity of ' + esc(p.name) + '">&minus;</button>' +
                '<output aria-live="polite">' + line.qty + '</output>' +
                '<button type="button" data-inc="' + esc(p.id) + '" aria-label="Increase quantity of ' + esc(p.name) + '">+</button>' +
              '</div>' +
              '<button type="button" class="link-danger" data-remove="' + esc(p.id) + '">Remove</button>' +
            '</div>' +
          '</li>';
      }).join('');

      $('#sum-subtotal').textContent = money(subtotal);
      $('#sum-delivery').textContent = fee === 0 ? 'Free' : money(fee);
      $('#sum-total').textContent = money(subtotal + fee);

      var hint = $('#delivery-hint');
      if (fee === 0) {
        hint.textContent = 'Free delivery unlocked — within Kathmandu Valley.';
      } else {
        var remaining = FREE_DELIVERY_OVER - subtotal;
        hint.textContent = 'Add ' + money(remaining) + ' more for free delivery.';
      }

      var checkoutTotal = $('#checkout-total');
      if (checkoutTotal) checkoutTotal.textContent = money(subtotal + fee);
    }

    linesNode.addEventListener('click', function (event) {
      var target = event.target.closest('button');
      if (!target) return;
      var cart = readCart();
      var id = target.getAttribute('data-inc') || target.getAttribute('data-dec') || target.getAttribute('data-remove');
      if (!id || !cart[id]) return;
      if (target.hasAttribute('data-inc')) cart[id] = Math.min(cart[id] + 1, 99);
      if (target.hasAttribute('data-dec')) {
        cart[id] -= 1;
        if (cart[id] <= 0) delete cart[id];
      }
      if (target.hasAttribute('data-remove')) delete cart[id];
      writeCart(cart);
      render();
    });

    function setError(fieldName, message) {
      var input = form.querySelector('[name="' + fieldName + '"]');
      if (!input) return;
      var wrapper = input.closest('.field');
      if (!wrapper) return;
      wrapper.classList.toggle('has-error', Boolean(message));
      var msg = wrapper.querySelector('.form-error');
      if (msg) msg.textContent = message || '';
      input.setAttribute('aria-invalid', message ? 'true' : 'false');
    }

    function readForm() {
      var data = new FormData(form);
      return {
        name: String(data.get('name') || '').trim(),
        phone: String(data.get('phone') || '').replace(/[\s-]/g, ''),
        address: String(data.get('address') || '').trim(),
        city: String(data.get('city') || ''),
        payment: String(data.get('payment') || ''),
        notes: String(data.get('notes') || '').trim(),
        consent: data.get('consent') === 'on',
        updatesOptIn: data.get('updatesOptIn') === 'on'
      };
    }

    function validate(values) {
      var errors = {};
      if (values.name.length < 2) errors.name = 'Please tell us who to call for.';
      else if (values.name.length > 80) errors.name = 'Please keep the name under 80 characters.';
      if (!/^(?:\+?977)?9[6-8]\d{8}$/.test(values.phone)) {
        errors.phone = 'Enter a 10-digit Nepali mobile number, e.g. 98XXXXXXXX.';
      }
      if (values.address.length < 8) errors.address = 'Add a street, ward and landmark so the rider can find you.';
      else if (values.address.length > 240) errors.address = 'Please shorten the address to under 240 characters.';
      if (!values.city) errors.city = 'Choose your delivery area.';
      if (!values.payment) errors.payment = 'Choose how you would like to pay.';
      if (!values.consent) errors.consent = 'Please tick the box so we may contact you about this order.';
      return errors;
    }

    /* One id per submission. The order desk uses it to make retries safe:
       a double click or a dropped connection returns the same order instead
       of creating a duplicate. */
    function requestId() {
      var bytes = new Uint8Array(16);
      var cryptoObj = window.crypto || window.msCrypto;
      if (!cryptoObj || !cryptoObj.getRandomValues) {
        return String(Date.now()) + Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2);
      }
      cryptoObj.getRandomValues(bytes);
      return Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    }

    function failureMessage(status, data) {
      if (status === 429) return 'We have several order requests from you already. Please wait a few minutes, or call the order desk.';
      if (status === 503) return 'The order desk is briefly unavailable. Please try again in a minute — your basket is still saved.';
      if (status === 413) return 'That basket is too large for one order. Please split it into two.';
      if (data && typeof data.message === 'string' && data.message) return data.message;
      if (!status) return 'We could not reach the order desk. Check your connection and try again — your basket is saved.';
      return 'We could not place that order just now. Please try again, or call the order desk.';
    }

    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var values = readForm();
        ['name', 'phone', 'address', 'city', 'payment'].forEach(function (key) { setError(key, ''); });
        var consentBox = form.querySelector('[name="consent"]');
        if (consentBox) consentBox.removeAttribute('aria-invalid');

        var errors = validate(values);
        var keys = Object.keys(errors);
        if (keys.length) {
          keys.forEach(function (key) {
            if (key === 'consent') {
              if (consentBox) {
                consentBox.setAttribute('aria-invalid', 'true');
                consentBox.focus();
              }
              var consentError = form.querySelector('.consent-block .form-error');
              if (consentError) consentError.textContent = errors.consent;
              return;
            }
            setError(key, errors[key]);
          });
          var first = form.querySelector('.has-error .input, .has-error .select, .has-error .textarea');
          if (first) first.focus();
          return;
        }

        var cart = readCart();
        var entries = cartEntries(cart);
        if (entries.length === 0) {
          render();
          return;
        }
        var submitButton = form.querySelector('[type="submit"]');
        var statusNode = $('#checkout-status');
        var originalLabel = submitButton ? submitButton.textContent : '';

        function finish() {
          if (!submitButton) return;
          submitButton.disabled = false;
          submitButton.removeAttribute('aria-busy');
          submitButton.textContent = originalLabel;
        }

        if (statusNode) statusNode.textContent = '';
        if (submitButton) {
          submitButton.disabled = true;
          submitButton.setAttribute('aria-busy', 'true');
          submitButton.textContent = 'Placing your order…';
        }

        if (!checkoutRef) setCheckoutRef(requestId());

        window.fetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            clientRef: checkoutRef,
            name: values.name,
            phone: values.phone,
            address: values.address,
            city: values.city,
            payment: values.payment,
            notes: values.notes,
            consent: values.consent === true,
            updatesOptIn: values.updatesOptIn === true,
            consentVersion: 'v1',
            items: entries.map(function (line) {
              return { id: line.product.id, qty: line.qty };
            })
          }),
          credentials: 'same-origin',
          cache: 'no-store'
        }).then(function (response) {
          return response.json().catch(function () { return null; }).then(function (data) {
            return { status: response.status, ok: response.ok, data: data };
          });
        }).then(function (result) {
          if (!result.ok || !result.data || !result.data.ok) {
            if (result.data && result.data.fields) {
              var mapped = 0;
              var otherMessages = [];
              Object.keys(result.data.fields).forEach(function (key) {
                if (['name', 'phone', 'address', 'city', 'payment'].indexOf(key) !== -1) {
                  setError(key, result.data.fields[key]);
                  mapped += 1;
                } else {
                  otherMessages.push(result.data.fields[key]);
                }
              });
              if (!mapped && statusNode && otherMessages.length) {
                statusNode.textContent = otherMessages[0];
              }
              var invalid = form.querySelector('.has-error .input, .has-error .select, .has-error .textarea');
              if (invalid) invalid.focus();
              return;
            }
            throw new Error(failureMessage(result.status, result.data));
          }

          var saved = result.data;
          var order = {
            ref: saved.ref,
            placedAt: new Date().toISOString(),
            customer: values,
            items: entries.map(function (line) {
              return { id: line.product.id, name: line.product.name, unit: line.product.unit, price: line.product.price, qty: line.qty };
            }),
            subtotal: saved.subtotal,
            delivery: saved.delivery,
            total: saved.total
          };

          writeCart({});
          showConfirmation(order, saved);
        }).catch(function (err) {
          if (statusNode) statusNode.textContent = (err && err.message) || failureMessage(0, null);
        }).then(finish, finish);
      });

      form.addEventListener('input', function (event) {
        var field = event.target.closest('.field');
        if (field && field.classList.contains('has-error')) {
          field.classList.remove('has-error');
          event.target.removeAttribute('aria-invalid');
        }
      });

      form.addEventListener('change', function (event) {
        if (event.target.name !== 'consent') return;
        event.target.removeAttribute('aria-invalid');
        var consentError = form.querySelector('.consent-block .form-error');
        if (consentError) consentError.textContent = '';
      });
    }

    function showConfirmation(order, saved) {
      var paymentCopy = {
        cod: 'Please keep ' + money(order.total) + ' ready in cash. Our rider will collect it on delivery.',
        esewa: 'We will call to confirm stock, then send an eSewa payment request to ' + order.customer.phone + '.',
        khalti: 'We will call to confirm stock, then send a Khalti payment request to ' + order.customer.phone + '.'
      };

      $('#conf-ref').textContent = order.ref;
      $('#conf-message').textContent =
        'Thank you, ' + order.customer.name.split(' ')[0] + '. We have your order for ' +
        order.customer.city + ' and will call ' + order.customer.phone + ' to confirm before dispatch.';
      $('#conf-pay').textContent = paymentCopy[order.customer.payment] || paymentCopy.cod;
      $('#conf-lines').innerHTML = order.items.map(function (item) {
        return '<div><span>' + esc(item.name) + ' &times; ' + item.qty + '</span><span>' + money(item.price * item.qty) + '</span></div>';
      }).join('') +
        '<div><span>Delivery</span><span>' + (order.delivery === 0 ? 'Free' : money(order.delivery)) + '</span></div>' +
        '<div><span><strong>Total</strong></span><span><strong>' + money(order.total) + '</strong></span></div>';

      /* Real gateway checkout is offered only when the site has merchant
         credentials for the chosen provider. Otherwise the existing
         "confirm by phone, then pay" flow applies. */
      var payActions = $('#conf-pay-actions');
      if (payActions && saved && saved.gateway && saved.payToken) {
        var label = order.customer.payment === 'esewa' ? 'eSewa' : 'Khalti';
        payActions.innerHTML = '<button class="btn btn-primary" type="button" id="conf-pay-now">Pay ' +
          money(order.total) + ' with ' + label + '</button>' +
          '<p class="form-note mt-2">You will be redirected to ' + label +
          ' and brought back here. The order is already saved either way.</p>';
        payActions.hidden = false;
        var payButton = $('#conf-pay-now');
        if (payButton) {
          payButton.addEventListener('click', function () {
            payButton.disabled = true;
            payButton.textContent = 'Opening ' + label + '…';
            window.fetch('/api/payments/initiate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify({ ref: saved.ref, token: saved.payToken }),
              credentials: 'same-origin',
              cache: 'no-store'
            }).then(function (response) {
              return response.json().catch(function () { return null; }).then(function (data) {
                return { ok: response.ok, data: data };
              });
            }).then(function (result) {
              if (result.ok && result.data && typeof result.data.url === 'string') {
                window.location.assign(result.data.url);
                return;
              }
              payButton.disabled = false;
              payButton.textContent = 'Pay ' + money(order.total) + ' with ' + label;
              var messages = {
                gateway_not_configured: label + ' is not switched on for this shop yet. We will call you with a payment request instead.',
                already_paid: 'This order is already marked paid.',
                gateway_error: label + ' could not start the payment. Please try again or pay on delivery.'
              };
              var note = payActions.querySelector('.form-note');
              var reason = result.data && result.data.error;
              if (note) note.textContent = messages[reason] || 'We could not open ' + label + '. Please try again, or pay on delivery.';
            }).catch(function () {
              payButton.disabled = false;
              payButton.textContent = 'Pay ' + money(order.total) + ' with ' + label;
              var note = payActions.querySelector('.form-note');
              if (note) note.textContent = 'No connection to ' + label + '. Your order is saved; we will call you instead.';
            });
          });
        }
      }

      body.hidden = true;
      emptyPanel.hidden = true;
      confirmation.hidden = false;
      confirmation.focus();
      syncCartCount();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    render();
  }

  /* ---------- Chrome ---------- */

  /* Grids are built after boot, so reveal observation has to be re-armed once
     each render lands. Cards fade up in a short stagger (see styles.css). */
  var revealObserver = null;

  function armReveals(root) {
    var nodes = $$('.reveal:not(.is-visible)', root || document);
    if (!nodes.length) return;
    if (revealObserver) nodes.forEach(function (node) { revealObserver.observe(node); });
    else nodes.forEach(function (node) { node.classList.add('is-visible'); });
  }

  function initChrome() {
    var toggle = $('[data-nav-toggle]');
    if (toggle) {
      toggle.addEventListener('click', function () {
        var open = document.body.classList.toggle('nav-open');
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      $$('.site-nav a').forEach(function (link) {
        link.addEventListener('click', function () {
          document.body.classList.remove('nav-open');
          toggle.setAttribute('aria-expanded', 'false');
        });
      });
      document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && document.body.classList.contains('nav-open')) {
          document.body.classList.remove('nav-open');
          toggle.setAttribute('aria-expanded', 'false');
          toggle.focus();
        }
      });
    }

    document.addEventListener('click', function (event) {
      var button = event.target.closest('[data-add]');
      if (!button) return;
      event.preventDefault();
      addToCart(button.getAttribute('data-add'), 1);
      button.classList.add('is-added');
      var label = button.textContent;
      button.textContent = 'Added';
      window.setTimeout(function () {
        button.classList.remove('is-added');
        button.textContent = label;
      }, 1400);
    });

    $$('[data-year]').forEach(function (node) {
      node.textContent = String(new Date().getFullYear());
    });

    syncCartCount();

    if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      revealObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            revealObserver.unobserve(entry.target);
          }
        });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    }
    armReveals(document);
  }

  function boot() {
    initChrome();
    var page = document.body.getAttribute('data-page');
    if (page === 'home') initHome();
    if (page === 'shop') initShop();
    if (page === 'product') initProduct();
    if (page === 'cart') initCart();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
