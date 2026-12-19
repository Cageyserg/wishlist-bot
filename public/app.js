/* Mini App «Wishlist» — vanilla JS, Telegram Web Apps SDK */
(function () {
  'use strict';

  // --- Telegram Web Apps SDK ---
  var tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  var initData = tg && tg.initData ? tg.initData : '';
  var tgUser = tg && tg.initDataUnsafe && tg.initDataUnsafe.user ? tg.initDataUnsafe.user : null;

  // --- Состояние ---
  var state = {
    me: null,            // { user: {...}, botUsername }
    items: [],           // мои подарки
    other: null,         // чужой профиль { user, wishlist, stats } — для перерисовки после брони
    editingId: null,     // id редактируемого подарка (null = создание)
    formPhoto: null,     // URL фото, подтянутое через /api/parse-link
    shareLink: '',
    themeMode: 'auto'    // 'auto' | 'dark' | 'light'
  };

  // --- DOM-шпаргалка ---
  function $(id) { return document.getElementById(id); }

  var els = {
    pageTitle: $('pageTitle'),
    authWarning: $('authWarning'),
    progressBlock: $('progressBlock'),
    progressLabel: $('progressLabel'),
    progressFill: $('progressFill'),
    myList: $('myList'),
    myEmpty: $('myEmpty'),
    addBtn: $('addBtn'),
    searchInput: $('searchInput'),
    searchBtn: $('searchBtn'),
    otherResult: $('otherResult'),
    shareLink: $('shareLink'),
    shareEmpty: $('shareEmpty'),
    copyBtn: $('copyBtn'),
    themeRow: $('themeRow'),
    itemModal: $('itemModal'),
    modalTitle: $('modalTitle'),
    fTitle: $('fTitle'),
    fLink: $('fLink'),
    fPrice: $('fPrice'),
    fCategory: $('fCategory'),
    fPriority: $('fPriority'),
    fDescription: $('fDescription'),
    parseStatus: $('parseStatus'),
    fBirthday: $('fBirthday'),
    birthdaySaveBtn: $('birthdaySaveBtn'),
    birthdayClearBtn: $('birthdayClearBtn'),
    formError: $('formError'),
    cancelBtn: $('cancelBtn'),
    saveBtn: $('saveBtn'),
    lightbox: $('lightbox'),
    lightboxClose: $('lightboxClose'),
    lightboxSwiper: $('lightboxSwiper'),
    lightboxWrapper: $('lightboxWrapper'),
    toast: $('toast')
  };

  // =====================================================
  // ТЕМА: themeParams Telegram + переключатель (localStorage)
  // =====================================================
  var THEME_KEY = 'wishlist-theme-mode';
  var THEME_VARS = [
    '--bg-color', '--card-bg', '--text-color', '--hint-color',
    '--accent-color', '--accent-text-color', '--border-color'
  ];

  function getStoredThemeMode() {
    try {
      var v = localStorage.getItem(THEME_KEY);
      return (v === 'dark' || v === 'light') ? v : 'auto';
    } catch (e) { return 'auto'; }
  }

  // Читает Telegram.WebApp.themeParams и раскладывает по CSS-переменным
  function applyTelegramTheme() {
    if (!tg || !tg.themeParams) return;
    var tp = tg.themeParams;
    var map = {
      '--bg-color': tp.bg_color,
      '--card-bg': tp.secondary_bg_color,
      '--text-color': tp.text_color,
      '--hint-color': tp.hint_color,
      '--accent-color': tp.button_color,
      '--accent-text-color': tp.button_text_color
      // --border-color не берём из themeParams — использует дефолт из CSS
    };
    for (var key in map) {
      if (map[key]) document.documentElement.style.setProperty(key, map[key]);
    }
  }

  function applyTheme() {
    var root = document.documentElement;
    if (state.themeMode === 'auto') {
      root.removeAttribute('data-theme');
      // сбрасываем инлайн-переменные, чтобы themeParams или дефолты CSS применились
      THEME_VARS.forEach(function (k) { root.style.removeProperty(k); });
      applyTelegramTheme();
    } else {
      root.setAttribute('data-theme', state.themeMode);
      // инлайн-переменные из themeParams мешали бы фиксированной палитре
      THEME_VARS.forEach(function (k) { root.style.removeProperty(k); });
    }
    updateThemeButtons();
  }

  function setThemeMode(mode) {
    state.themeMode = (mode === 'dark' || mode === 'light') ? mode : 'auto';
    try { localStorage.setItem(THEME_KEY, state.themeMode); } catch (e) { /* приватный режим */ }
    applyTheme();
  }

  function updateThemeButtons() {
    if (!els.themeRow) return;
    els.themeRow.querySelectorAll('.theme-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-theme-mode') === state.themeMode);
    });
  }

  if (els.themeRow) {
    els.themeRow.addEventListener('click', function (e) {
      var btn = e.target.closest('.theme-btn');
      if (!btn) return;
      setThemeMode(btn.getAttribute('data-theme-mode'));
      haptic();
    });
  }

  // =====================================================
  // Тосты и haptic
  // =====================================================
  var toastTimer = null;
  function showToast(text) {
    els.toast.textContent = text;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.add('hidden'); }, 2500);
  }

  function haptic(kind) {
    try {
      if (!tg || !tg.HapticFeedback) return;
      if (kind === 'success') tg.HapticFeedback.notificationOccurred('success');
      else if (kind === 'error') tg.HapticFeedback.notificationOccurred('error');
      else tg.HapticFeedback.impactOccurred('light');
    } catch (e) { /* haptic не критичен */ }
  }

  // =====================================================
  // API (initData в заголовке Authorization: tma <initData>)
  // =====================================================
  function api(path, opts) {
    opts = opts || {};
    var headers = { 'Content-Type': 'application/json' };
    if (initData) headers['Authorization'] = 'tma ' + initData;
    return fetch(path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.error || 'Ошибка сервера (' + res.status + ')');
        return data;
      });
    });
  }

  // --- Экранирование HTML для карточек ---
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // =====================================================
  // Skeleton-загрузка (показываем, пока fetch не вернул данные)
  // =====================================================
  function skeletonHTML(count) {
    var one =
      '<div class="skeleton-card">' +
        '<div class="sk-line sk-title"></div>' +
        '<div class="sk-line sk-price"></div>' +
        '<div class="sk-line sk-text"></div>' +
        '<div class="sk-line sk-text short"></div>' +
      '</div>';
    var html = '';
    for (var i = 0; i < (count || 3); i++) html += one;
    return html;
  }

  function showSkeleton(container, count) {
    container.innerHTML = skeletonHTML(count || 3);
  }

  function clearSkeleton(container) {
    container.innerHTML = '';
  }

  // =====================================================
  // Прогресс-бар «Исполнения желаний»
  // Данные: stats.total / stats.reserved из API; если полей нет —
  // fallback по массиву items (reserved-флаги), иначе блок скрыт.
  // =====================================================
  function updateProgress(stats, items) {
    var total = null;
    var reserved = null;
    if (stats && isFinite(stats.total) && isFinite(stats.reserved)) {
      total = Number(stats.total);
      reserved = Number(stats.reserved);
    } else if (items && items.length) {
      total = items.length;
      reserved = items.filter(function (i) {
        return !!(i && (i.is_reserved || i.reserved || i.reserved_by || i.reservedBy));
      }).length;
    }
    if (total === null || total <= 0) {
      els.progressBlock.classList.add('hidden');
      return;
    }
    if (reserved > total) reserved = total;
    els.progressBlock.classList.remove('hidden');
    els.progressLabel.textContent = reserved + ' из ' + total + ' подарков забронировано';
    var pct = Math.round((reserved / total) * 100);
    // анимация заполнения при загрузке: старт с 0, затем цель
    els.progressFill.style.transition = 'none';
    els.progressFill.style.width = '0%';
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        els.progressFill.style.transition = '';
        els.progressFill.style.width = pct + '%';
      });
    });
  }

  // =====================================================
  // Галерея фото (Swiper) + лайтбокс
  // =====================================================
  function getPhotos(item) {
    var out = [];
    if (item && Array.isArray(item.photos)) {
      item.photos.forEach(function (p) {
        var url = (typeof p === 'string') ? p : (p && (p.url || p.src));
        if (url && /^https?:\/\//.test(url)) out.push(url);
      });
    }
    return out;
  }

  function galleryHTML(photos) {
    var slides = photos.map(function (src) {
      return '<div class="swiper-slide"><img src="' + esc(src) + '" alt="Фото подарка" loading="lazy"></div>';
    }).join('');
    return '<div class="card-gallery swiper" data-gallery>' +
      '<div class="swiper-wrapper">' + slides + '</div>' +
      (photos.length > 1 ? '<div class="swiper-pagination"></div>' : '') +
      '</div>';
  }

  function initCardGalleries(root) {
    if (typeof Swiper === 'undefined' || !root) return;
    root.querySelectorAll('.card-gallery').forEach(function (el) {
      if (el.__swiperInited) return;
      el.__swiperInited = true;
      try {
        new Swiper(el, {
          slidesPerView: 1,
          spaceBetween: 8,
          watchOverflow: true,
          pagination: el.querySelector('.swiper-pagination') ? { el: el.querySelector('.swiper-pagination') } : false
        });
      } catch (e) { /* карусель необязательна — фото останется видимым */ }
    });
  }

  // Тап по фото → лайтбокс
  document.addEventListener('click', function (e) {
    var slide = e.target.closest('.card-gallery .swiper-slide');
    if (!slide) return;
    var gallery = slide.closest('.card-gallery');
    if (!gallery) return;
    var imgs = Array.prototype.map.call(
      gallery.querySelectorAll('.swiper-slide img'),
      function (img) { return img.getAttribute('src'); }
    ).filter(Boolean);
    var idx = 0;
    var slidesEls = gallery.querySelectorAll('.swiper-slide');
    for (var i = 0; i < slidesEls.length; i++) {
      if (slidesEls[i] === slide) { idx = i; break; }
    }
    openLightbox(imgs, idx);
  });

  var lightboxSwiper = null;

  function openLightbox(photos, index) {
    if (!photos || !photos.length) return;
    els.lightboxWrapper.innerHTML = photos.map(function (src) {
      return '<div class="swiper-slide"><img src="' + esc(src) + '" alt=""></div>';
    }).join('');
    els.lightbox.classList.remove('hidden');
    if (typeof Swiper !== 'undefined') {
      try {
        lightboxSwiper = new Swiper(els.lightboxSwiper, {
          initialSlide: index || 0,
          loop: photos.length > 1,
          pagination: { el: els.lightboxSwiper.querySelector('.lightbox-pagination') }
        });
      } catch (e) { /* без свайпа просто покажем фото */ }
    }
    haptic();
  }

  function closeLightbox() {
    els.lightbox.classList.add('hidden');
    if (lightboxSwiper) {
      try { lightboxSwiper.destroy(true, true); } catch (e) { /* noop */ }
      lightboxSwiper = null;
    }
    els.lightboxWrapper.innerHTML = '';
  }

  if (els.lightboxClose) els.lightboxClose.addEventListener('click', closeLightbox);
  els.lightbox.addEventListener('click', function (e) {
    if (e.target === els.lightbox) closeLightbox(); // тап по затемнению
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !els.lightbox.classList.contains('hidden')) closeLightbox();
  });

  // =====================================================
  // Карточка подарка
  // mode: 'mine' — мои (изменить/удалить); 'public' — чужие (бронь); undefined — без действий
  // =====================================================

  // Справочники category/priority (синхронно с models/WishlistItem.js и src/webapp.js)
  var CATEGORIES = {
    tech: '📱 Техника',
    books: '📚 Книги',
    clothes: '👕 Одежда',
    home: '🏠 Дом',
    hobby: '🎨 Хобби',
    other: '🎁 Другое'
  };
  var PRIORITIES = {
    must_have: '🔥 Обязательно',
    would_like: '💙 Хотелось бы',
    just_idea: '💭 Просто идея'
  };

  /** Мой telegram_id (для сравнения с reserved_by) или null */
  function myTelegramId() {
    if (state.me && state.me.user && state.me.user.telegram_id != null) {
      return String(state.me.user.telegram_id);
    }
    if (tgUser && tgUser.id != null) return String(tgUser.id);
    return null;
  }

  /** Забронировано ли текущим пользователем */
  function reservedByMe(item) {
    var myId = myTelegramId();
    return !!(myId && item.is_reserved && String(item.reserved_by) === myId);
  }

  function renderCard(item, mode, index) {
    var unavailable = item.is_available === false;
    var card = document.createElement('div');
    card.className = 'card' + (unavailable ? ' card-unavailable' : '');
    // stagger-появление при загрузке
    card.style.animationDelay = (Math.min(index || 0, 10) * 60) + 'ms';

    var photos = getPhotos(item);
    var html = '';
    if (photos.length) html += galleryHTML(photos);

    // Бейджи: категория, приоритет, бронь / недоступность
    html += '<div class="card-badges">';
    if (item.category && CATEGORIES[item.category]) {
      html += '<span class="chip chip-cat">' + CATEGORIES[item.category] + '</span>';
    }
    if (item.priority && PRIORITIES[item.priority]) {
      html += '<span class="chip chip-prio chip-' + esc(item.priority) + '">' + PRIORITIES[item.priority] + '</span>';
    }
    if (unavailable) {
      html += '<span class="chip chip-unavailable">⛔ Недоступен</span>';
    } else if (item.is_reserved) {
      var namePart = (item.reserved_by_name && !reservedByMe(item)) ? ', ' + esc(item.reserved_by_name) : '';
      html += '<span class="chip chip-reserved">🔒 Забронировано' + namePart + '</span>';
    }
    html += '</div>';

    html += '<div class="card-title">' + esc(item.title) + '</div>';
    if (item.price) html += '<div class="card-price">' + esc(item.price) + '</div>';
    if (item.description) html += '<div class="card-description">' + esc(item.description) + '</div>';
    if (item.link) {
      html += '<a class="card-link" href="' + esc(item.link) + '" target="_blank" rel="noopener">' +
        esc(item.link) + '</a>';
    }
    if (mode === 'mine') {
      html += '<div class="card-actions">' +
        '<button class="btn" data-act="edit" data-id="' + esc(item.id) + '">✏️ Изменить</button>' +
        '<button class="btn btn-danger" data-act="delete" data-id="' + esc(item.id) + '">🗑 Удалить</button>' +
        '</div>';
    } else if (mode === 'public' && !unavailable) {
      // Недоступный подарок бронировать нельзя (backend вернёт 409)
      if (reservedByMe(item)) {
        html += '<div class="card-actions">' +
          '<button class="btn btn-unreserve" data-act="unreserve" data-id="' + esc(item.id) + '">↩️ Снять бронь</button>' +
          '</div>';
      } else if (!item.is_reserved) {
        html += '<div class="card-actions">' +
          '<button class="btn btn-reserve" data-act="reserve" data-id="' + esc(item.id) + '">🎯 Забронировать</button>' +
          '</div>';
      }
      // Если забронировал другой — только бейдж «🔒 Забронировано, @name», без кнопки
    }
    card.innerHTML = html;
    return card;
  }

  // Tap-эффект карточек на тач-устройствах (:active работает и без этого,
  // но на части WebView :active может не срабатывать)
  document.addEventListener('touchstart', function (e) {
    var card = e.target.closest('.card');
    if (!card || e.target.closest('button') || e.target.closest('a')) return;
    card.classList.add('tapped');
    setTimeout(function () { card.classList.remove('tapped'); }, 400);
  }, { passive: true });

  // =====================================================
  // «Мой вишлист»
  // =====================================================
  function renderMyList() {
    els.myList.innerHTML = '';
    if (!state.items.length) {
      els.myEmpty.classList.remove('hidden');
      return;
    }
    els.myEmpty.classList.add('hidden');
    state.items.forEach(function (item, i) {
      els.myList.appendChild(renderCard(item, 'mine', i));
    });
    initCardGalleries(els.myList);
  }

  function loadMyWishlist() {
    if (!initData) {
      els.myEmpty.classList.remove('hidden');
      return;
    }
    // skeleton вместо спиннера, пока fetch не вернул данные
    els.myEmpty.classList.add('hidden');
    showSkeleton(els.myList, 3);
    api('/api/wishlist').then(function (data) {
      state.items = data.items || [];
      clearSkeleton(els.myList);
      renderMyList();
      updateProgress(data.stats, state.items);
    }).catch(function (err) {
      clearSkeleton(els.myList);
      els.myEmpty.classList.remove('hidden');
      els.myEmpty.textContent = '⚠️ ' + err.message;
      els.progressBlock.classList.add('hidden');
      haptic('error');
    });
  }

  // =====================================================
  // Модальное окно: создание/редактирование
  // =====================================================
  function openModal(item) {
    state.editingId = item ? item.id : null;
    state.formPhoto = null;
    els.modalTitle.textContent = item ? 'Редактировать подарок' : 'Новый подарок';
    els.fTitle.value = item ? item.title : '';
    els.fLink.value = item && item.link ? item.link : '';
    els.fPrice.value = item && item.price ? item.price : '';
    els.fDescription.value = item && item.description ? item.description : '';
    if (els.fCategory) {
      els.fCategory.value = (item && CATEGORIES[item.category]) ? item.category : 'other';
    }
    if (els.fPriority) {
      els.fPriority.value = (item && PRIORITIES[item.priority]) ? item.priority : 'would_like';
    }
    resetParseStatus();
    els.formError.classList.add('hidden');
    els.itemModal.classList.remove('hidden');
    haptic();
  }

  function closeModal() {
    els.itemModal.classList.add('hidden');
    state.editingId = null;
    state.formPhoto = null;
    resetParseStatus();
  }

  function collectForm() {
    var payload = {
      title: els.fTitle.value.trim(),
      link: els.fLink.value.trim(),
      price: els.fPrice.value.trim(),
      description: els.fDescription.value.trim(),
      category: els.fCategory ? els.fCategory.value : undefined,
      priority: els.fPriority ? els.fPriority.value : undefined
    };
    // Фото, подтянутое из parse-link, уезжает в photos[] (строка URL ≤200 симв — как и file_id)
    if (state.formPhoto) payload.photos = [state.formPhoto];
    return payload;
  }

  function saveItem() {
    var payload = collectForm();
    if (!payload.title) {
      els.formError.textContent = 'Укажите название подарка';
      els.formError.classList.remove('hidden');
      return;
    }
    els.formError.classList.add('hidden');
    var path = state.editingId ? '/api/wishlist/' + state.editingId : '/api/wishlist';
    var method = state.editingId ? 'PATCH' : 'POST';
    api(path, { method: method, body: payload }).then(function () {
      var wasEditing = state.editingId;
      closeModal();
      showToast(wasEditing ? '✅ Подарок обновлён' : '✅ Подарок добавлен');
      haptic('success');
      loadMyWishlist();
    }).catch(function (err) {
      els.formError.textContent = err.message;
      els.formError.classList.remove('hidden');
      haptic('error');
    });
  }

  function deleteItem(id) {
    if (!confirm('Удалить подарок?')) return;
    api('/api/wishlist/' + id, { method: 'DELETE' }).then(function () {
      showToast('🗑 Подарок удалён');
      haptic('success');
      loadMyWishlist();
    }).catch(function (err) {
      showToast('⚠️ ' + err.message);
      haptic('error');
    });
  }

  // =====================================================
  // Автозаполнение формы по ссылке (POST /api/parse-link)
  // При null/ошибке форма не ломается — просто подсказка.
  // =====================================================
  var parseBusy = false;

  function resetParseStatus() {
    if (!els.parseStatus) return;
    els.parseStatus.classList.add('hidden');
    els.parseStatus.innerHTML = '';
  }

  function setParseStatus(html) {
    if (!els.parseStatus) return;
    if (!html) { resetParseStatus(); return; }
    els.parseStatus.innerHTML = html;
    els.parseStatus.classList.remove('hidden');
  }

  function handleLinkInput() {
    var url = els.fLink.value.trim();
    if (!/^https?:\/\//i.test(url)) { resetParseStatus(); return; }
    if (parseBusy) return;
    parseBusy = true;
    setParseStatus('<span class="spinner" aria-hidden="true"></span> Загружаем информацию о товаре…');
    api('/api/parse-link', { method: 'POST', body: { url: url } }).then(function (data) {
      if (!data) {
        setParseStatus('ℹ️ Не удалось распарсить ссылку — заполните поля вручную.');
        haptic('error');
        return;
      }
      var filled = [];
      if (data.title && !els.fTitle.value.trim()) {
        els.fTitle.value = String(data.title).slice(0, 200);
        filled.push('название');
      }
      if (data.description && !els.fDescription.value.trim()) {
        els.fDescription.value = String(data.description).slice(0, 500);
        filled.push('описание');
      }
      if (data.price && !els.fPrice.value.trim()) {
        els.fPrice.value = String(data.price).slice(0, 50);
        filled.push('цену');
      }
      state.formPhoto = null;
      var photoNote = '';
      if (data.image && /^https?:\/\//i.test(data.image)) {
        if (data.image.length <= 200) {
          state.formPhoto = data.image;
          filled.push('фото');
        } else {
          photoNote = ' Фото не добавлено: ссылка слишком длинная (>200 символов).';
        }
      }
      var statusHtml = filled.length
        ? '✨ Заполнено: ' + esc(filled.join(', ')) + '.'
        : 'ℹ️ Новых данных по ссылке нет — поля оставлены как есть.';
      if (state.formPhoto) {
        statusHtml += '<div class="parse-photo">' +
          '<img src="' + esc(state.formPhoto) + '" alt="Подтянутое фото" loading="lazy">' +
          '<button type="button" class="parse-photo-remove" id="parsePhotoRemove">✕ Убрать фото</button>' +
          '</div>';
      }
      setParseStatus(statusHtml + esc(photoNote));
      // Кнопка «убрать фото» (внутри parseStatus, который мы только что отрисовали)
      var rm = document.getElementById('parsePhotoRemove');
      if (rm) {
        rm.addEventListener('click', function () {
          state.formPhoto = null;
          setParseStatus('Фото убрано из формы.');
        });
      }
      if (filled.length) haptic('success');
    }).catch(function () {
      setParseStatus('⚠️ Не удалось загрузить данные по ссылке — заполните поля вручную.');
      haptic('error');
    }).then(function () {
      parseBusy = false;
    });
  }

  // Срабатывает на вставку/потерю фокуса в поле «Ссылка»
  els.fLink.addEventListener('change', handleLinkInput);
  els.fLink.addEventListener('paste', function () {
    // значение вставит браузер после события — читаем со следующего тика
    setTimeout(handleLinkInput, 0);
  });

  // =====================================================
  // Делегирование кликов по карточкам (изменить/удалить)
  els.myList.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
    var id = btn.getAttribute('data-id');
    var item = state.items.find(function (it) { return String(it.id) === String(id); });
    if (!item) return;
    if (btn.getAttribute('data-act') === 'edit') openModal(item);
    else deleteItem(id);
  });

  // =====================================================
  // «Чужой вишлист»
  // =====================================================
  function renderProfile(data) {
    state.other = data;
    var u = data.user || {};
    var items = data.wishlist || data.items || [];
    var stats = data.stats || {};
    var html = '<div class="profile-card">' +
      '<div class="profile-name">' + esc(u.first_name || 'Пользователь') +
      (u.last_name ? ' ' + esc(u.last_name) : '') + '</div>';
    if (u.username) html += '<div class="profile-username">@' + esc(u.username) + '</div>';
    html += '<div class="profile-count">🎁 Подарков: ' + items.length +
      (isFinite(stats.unavailable) && stats.unavailable > 0 ? ' · ⛔ Недоступно: ' + stats.unavailable : '') +
      '</div>' +
      '</div>';
    if (!items.length) {
      html += '<div class="empty">🎁 Подарков пока нет</div>';
    } else {
      html += '<div class="cards">';
      items.forEach(function (item, i) { html += renderCard(item, 'public', i).outerHTML; });
      html += '</div>';
    }
    els.otherResult.innerHTML = html;
    els.otherResult.classList.remove('hidden');
    initCardGalleries(els.otherResult);
    updateProgress(data.stats, items);
  }

  // --- Бронирование чужого подарка (POST/DELETE /api/wishlist/:id/reserve) ---
  var reserveBusy = false;

  function toggleReserve(id, unreserve) {
    if (reserveBusy) return;
    if (!initData) {
      showToast('⚠️ Откройте Mini App через кнопку в боте');
      haptic('error');
      return;
    }
    reserveBusy = true;
    api('/api/wishlist/' + encodeURIComponent(id) + '/reserve', {
      method: unreserve ? 'DELETE' : 'POST'
    }).then(function (data) {
      showToast(unreserve ? '↩️ Бронь снята' : '🎉 Подарок забронирован!');
      haptic('success');
      // Точечное обновление карточки из ответа API + перерисовка профиля
      if (data && data.item && state.other) {
        var items = state.other.wishlist || [];
        for (var i = 0; i < items.length; i++) {
          if (String(items[i].id) === String(id)) {
            items[i] = data.item;
            break;
          }
        }
        renderProfile(state.other);
      }
    }).catch(function (err) {
      showToast('⚠️ ' + err.message);
      haptic('error');
      // 409 «уже забронирован» — обновим данные, чтобы кнопка стала неактивной
      if (state.other) loadOtherProfile();
    }).then(function () {
      reserveBusy = false;
    });
  }

  function loadOtherProfile() {
    if (!state.other) return;
    var u = state.other.user || {};
    var path;
    if (u.username) path = '/api/user/username/' + encodeURIComponent(u.username);
    else if (u.telegram_id) path = '/api/user/' + encodeURIComponent(u.telegram_id);
    else return;
    api(path).then(function (data) {
      renderProfile(data);
    }).catch(function () { /* оставляем текущую отрисовку */ });
  }

  // Делегирование кликов по бронированию в чужом вишлисте
  els.otherResult.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act="reserve"], button[data-act="unreserve"]');
    if (!btn) return;
    toggleReserve(btn.getAttribute('data-id'), btn.getAttribute('data-act') === 'unreserve');
  });

  function searchOther() {
    var raw = els.searchInput.value.trim();
    if (!raw) { showToast('Введите ID или @username'); return; }
    var path;
    if (/^@?[A-Za-z][A-Za-z0-9_]{4,31}$/.test(raw)) {
      // выглядит как username (или чистый username без @)
      path = '/api/user/username/' + encodeURIComponent(raw.replace(/^@/, ''));
    } else if (/^\d+$/.test(raw)) {
      path = '/api/user/' + encodeURIComponent(raw);
    } else {
      showToast('Введите Telegram ID (число) или @username');
      return;
    }
    // skeleton вместо «Ищем…»
    els.otherResult.innerHTML = skeletonHTML(2);
    els.otherResult.classList.remove('hidden');
    api(path).then(renderProfile).catch(function (err) {
      els.otherResult.innerHTML = '<div class="empty">⚠️ ' + esc(err.message) + '</div>';
      els.progressBlock.classList.add('hidden');
      haptic('error');
    });
  }

  // =====================================================
  // «Поделиться»
  // =====================================================
  function renderShare() {
    if (!state.me || !state.me.user || !state.me.botUsername) {
      els.shareLink.textContent = 'Откройте Mini App через кнопку в боте.';
      els.shareEmpty.classList.remove('hidden');
      els.copyBtn.classList.add('hidden');
      return;
    }
    var id = state.me.user.telegram_id || state.me.user.id;
    var link = 'https://t.me/' + state.me.botUsername + '?start=view_' + id;
    state.shareLink = link;
    els.shareLink.textContent = link;
    els.shareEmpty.classList.add('hidden');
    els.copyBtn.classList.remove('hidden');
  }

  function copyShareLink() {
    if (!state.shareLink) { showToast('Ссылка недоступна'); return; }
    function done() { showToast('✅ Ссылка скопирована'); haptic('success'); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(state.shareLink).then(done).catch(function () { fallbackCopy(); });
    } else {
      fallbackCopy();
    }
  }

  function fallbackCopy() {
    var ta = document.createElement('textarea');
    ta.value = state.shareLink;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); showToast('✅ Ссылка скопирована'); }
    catch (e) { showToast('Не удалось скопировать — скопируйте вручную'); }
    document.body.removeChild(ta);
  }

  // =====================================================
  // День рождения (PATCH /api/me/birthday) — вкладка «Настройки»
  // =====================================================
  function isoToDateInput(value) {
    if (!value) return '';
    // ISO-строка или дата mongoose → YYYY-MM-DD
    var m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? m[0] : '';
  }

  function renderBirthday(user) {
    if (!els.fBirthday) return;
    els.fBirthday.value = isoToDateInput(user && user.birthday);
  }

  function saveBirthday(clear) {
    if (!initData) {
      showToast('⚠️ Откройте Mini App через кнопку в боте');
      haptic('error');
      return;
    }
    var value = clear ? null : (els.fBirthday.value || null);
    if (!clear && !value) {
      showToast('Укажите дату рождения');
      return;
    }
    api('/api/me/birthday', { method: 'PATCH', body: { birthday: value } }).then(function (data) {
      if (data && data.user) {
        state.me = state.me || {};
        state.me.user = data.user;
        renderBirthday(data.user);
      }
      showToast(clear ? 'Дата рождения очищена' : '🎂 День рождения сохранён');
      haptic('success');
    }).catch(function (err) {
      showToast('⚠️ ' + err.message);
      haptic('error');
    });
  }

  if (els.birthdaySaveBtn) els.birthdaySaveBtn.addEventListener('click', function () { saveBirthday(false); });
  if (els.birthdayClearBtn) els.birthdayClearBtn.addEventListener('click', function () { saveBirthday(true); });

  // =====================================================
  // Переключение вкладок
  // =====================================================
  var TAB_TITLES = {
    my: '🎁 Мой вишлист',
    other: '👤 Чужой вишлист',
    share: '🔗 Поделиться',
    settings: '⚙️ Настройки'
  };

  function switchTab(name) {
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.remove('active'); });
    document.querySelectorAll('.tab-btn').forEach(function (b) { b.classList.remove('active'); });
    var tab = document.getElementById('tab-' + name);
    if (tab) tab.classList.add('active');
    var btn = document.querySelector('.tab-btn[data-tab="' + name + '"]');
    if (btn) btn.classList.add('active');
    els.pageTitle.textContent = TAB_TITLES[name] || '';
    haptic();
  }

  document.querySelectorAll('.tab-btn').forEach(function (btn) {
    btn.addEventListener('click', function () { switchTab(btn.getAttribute('data-tab')); });
  });

  // --- Обработчики модалки ---
  els.addBtn.addEventListener('click', function () { openModal(null); });
  els.cancelBtn.addEventListener('click', closeModal);
  els.saveBtn.addEventListener('click', saveItem);
  els.itemModal.addEventListener('click', function (e) {
    if (e.target === els.itemModal) closeModal(); // клик по затемнению
  });

  // --- Обработчики поиска/шаринга ---
  els.searchBtn.addEventListener('click', searchOther);
  els.searchInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') searchOther();
  });
  els.copyBtn.addEventListener('click', copyShareLink);

  // =====================================================
  // Инициализация
  // =====================================================
  function init() {
    state.themeMode = getStoredThemeMode();
    if (tg) {
      tg.ready();
      tg.expand();
      // автоприменение темы Telegram, в т.ч. при смене темы в приложении
      if (tg.onEvent) {
        tg.onEvent('themeChanged', function () {
          if (state.themeMode === 'auto') applyTheme();
        });
      }
    }
    applyTheme();
    if (!tgUser || !initData) {
      els.authWarning.classList.remove('hidden');
    }
    // Профиль + deep link для «Поделиться»
    if (initData) {
      api('/api/me').then(function (data) {
        state.me = data;
        renderShare();
        renderBirthday(data.user);
        loadMyWishlist();
      }).catch(function () {
        els.authWarning.classList.remove('hidden');
        loadMyWishlist();
      });
    } else {
      loadMyWishlist();
    }
    switchTab('my');
  }

  init();
})();