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
    editingId: null,     // id редактируемого подарка (null = создание)
    shareLink: ''
  };

  // --- DOM-шпаргалка ---
  function $(id) { return document.getElementById(id); }

  var els = {
    pageTitle: $('pageTitle'),
    authWarning: $('authWarning'),
    myList: $('myList'),
    myLoading: $('myLoading'),
    myEmpty: $('myEmpty'),
    addBtn: $('addBtn'),
    searchInput: $('searchInput'),
    searchBtn: $('searchBtn'),
    otherResult: $('otherResult'),
    shareLink: $('shareLink'),
    shareEmpty: $('shareEmpty'),
    copyBtn: $('copyBtn'),
    itemModal: $('itemModal'),
    modalTitle: $('modalTitle'),
    fTitle: $('fTitle'),
    fLink: $('fLink'),
    fPrice: $('fPrice'),
    fDescription: $('fDescription'),
    formError: $('formError'),
    cancelBtn: $('cancelBtn'),
    saveBtn: $('saveBtn'),
    toast: $('toast')
  };

  // --- Тема из themeParams ---
  function applyTheme() {
    if (!tg || !tg.themeParams) return;
    var tp = tg.themeParams;
    var map = {
      '--bg': tp.bg_color,
      '--card': tp.secondary_bg_color,
      '--text': tp.text_color,
      '--hint': tp.hint_color,
      '--button': tp.button_color,
      '--button-text': tp.button_text_color
    };
    for (var key in map) {
      if (map[key]) document.documentElement.style.setProperty(key, map[key]);
    }
  }

  // --- Тосты ---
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

  // --- Запросы к API (initData в заголовке Authorization: tma <initData>) ---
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

  // --- Карточка подарка ---
  function renderCard(item, withActions) {
    var card = document.createElement('div');
    card.className = 'card';
    var html = '<div class="card-title">' + esc(item.title) + '</div>';
    if (item.price) html += '<div class="card-price">' + esc(item.price) + '</div>';
    if (item.description) html += '<div class="card-description">' + esc(item.description) + '</div>';
    if (item.link) {
      html += '<a class="card-link" href="' + esc(item.link) + '" target="_blank" rel="noopener">' +
        esc(item.link) + '</a>';
    }
    if (withActions) {
      html += '<div class="card-actions">' +
        '<button class="btn" data-act="edit" data-id="' + esc(item.id) + '">✏️ Изменить</button>' +
        '<button class="btn btn-danger" data-act="delete" data-id="' + esc(item.id) + '">🗑 Удалить</button>' +
        '</div>';
    }
    card.innerHTML = html;
    return card;
  }

  // --- «Мой вишлист» ---
  function renderMyList() {
    els.myList.innerHTML = '';
    if (!state.items.length) {
      els.myEmpty.classList.remove('hidden');
      return;
    }
    els.myEmpty.classList.add('hidden');
    state.items.forEach(function (item) {
      els.myList.appendChild(renderCard(item, true));
    });
  }

  function loadMyWishlist() {
    if (!initData) {
      els.myLoading.classList.add('hidden');
      return;
    }
    els.myLoading.classList.remove('hidden');
    api('/api/wishlist').then(function (data) {
      state.items = data.items || [];
      els.myLoading.classList.add('hidden');
      renderMyList();
    }).catch(function (err) {
      els.myLoading.classList.add('hidden');
      els.myEmpty.classList.remove('hidden');
      els.myEmpty.textContent = '⚠️ ' + err.message;
      haptic('error');
    });
  }

  // --- Модальное окно: создание/редактирование ---
  function openModal(item) {
    state.editingId = item ? item.id : null;
    els.modalTitle.textContent = item ? 'Редактировать подарок' : 'Новый подарок';
    els.fTitle.value = item ? item.title : '';
    els.fLink.value = item && item.link ? item.link : '';
    els.fPrice.value = item && item.price ? item.price : '';
    els.fDescription.value = item && item.description ? item.description : '';
    els.formError.classList.add('hidden');
    els.itemModal.classList.remove('hidden');
    haptic();
  }

  function closeModal() {
    els.itemModal.classList.add('hidden');
    state.editingId = null;
  }

  function collectForm() {
    return {
      title: els.fTitle.value.trim(),
      link: els.fLink.value.trim(),
      price: els.fPrice.value.trim(),
      description: els.fDescription.value.trim()
    };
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
      closeModal();
      showToast(state.editingId ? '✅ Подарок обновлён' : '✅ Подарок добавлен');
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

  // --- «Чужой вишлист» ---
  function renderProfile(data) {
    var u = data.user || {};
    var items = data.wishlist || data.items || [];
    var html = '<div class="profile-card">' +
      '<div class="profile-name">' + esc(u.first_name || 'Пользователь') +
      (u.last_name ? ' ' + esc(u.last_name) : '') + '</div>';
    if (u.username) html += '<div class="profile-username">@' + esc(u.username) + '</div>';
    html += '<div class="profile-count">🎁 Подарков: ' + items.length + '</div>' +
      '</div>';
    if (!items.length) {
      html += '<div class="empty">🎁 Подарков пока нет</div>';
    } else {
      html += '<div class="cards">';
      items.forEach(function (item) { html += renderCard(item, false).outerHTML; });
      html += '</div>';
    }
    els.otherResult.innerHTML = html;
    els.otherResult.classList.remove('hidden');
  }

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
    els.otherResult.innerHTML = '<div class="hint">Ищем…</div>';
    els.otherResult.classList.remove('hidden');
    api(path).then(renderProfile).catch(function (err) {
      els.otherResult.innerHTML = '<div class="empty">⚠️ ' + esc(err.message) + '</div>';
      haptic('error');
    });
  }

  // --- «Поделиться» ---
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

  // --- Переключение вкладок ---
  var TAB_TITLES = {
    my: '🎁 Мой вишлист',
    other: '👤 Чужой вишлист',
    share: '🔗 Поделиться'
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

  // --- Инициализация ---
  function init() {
    if (tg) {
      tg.ready();
      tg.expand();
      applyTheme();
    }
    if (!tgUser || !initData) {
      els.authWarning.classList.remove('hidden');
    }
    // Профиль + deep link для «Поделиться»
    if (initData) {
      api('/api/me').then(function (data) {
        state.me = data;
        renderShare();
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