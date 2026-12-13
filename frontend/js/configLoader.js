/*!
 * FedchBucket — configLoader.js
 * Загрузка артефактов контракта: frontend/config/abi.json + frontend/config/contract.json.
 * Используется web3Service.js. Кеширует результат в памяти.
 *
 * Подключение: <script src="js/configLoader.js"></script> (до web3Service.js)
 */
(function (global) {
  'use strict';

  var CACHE = null;
  var ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
  var ZERO_ADDRESS = /^0x0{40}$/i;

  function fbError(code, message) {
    var error = new Error(message);
    error.name = 'FedchBucketError';
    error.code = code;
    return error;
  }

  function baseUrl() {
    if (global.document && global.document.baseURI) return global.document.baseURI;
    if (global.location && global.location.href) return global.location.href;
    return 'http://localhost/';
  }

  function resolvePath(path) {
    try {
      return new URL(path, baseUrl()).href;
    } catch (error) {
      return path;
    }
  }

  async function fetchJson(path) {
    var url = resolvePath(path);
    var response;

    try {
      response = await global.fetch(url, { cache: 'no-cache' });
    } catch (error) {
      throw fbError(
        'RPC_ERROR',
        'Не удалось загрузить ' + path + '. Откройте frontend через локальный веб-сервер (например, npx serve frontend), иначе fetch заблокирован браузером.'
      );
    }

    if (!response || !response.ok) {
      throw fbError('RPC_ERROR', 'Не удалось загрузить ' + path + ' (HTTP ' + (response ? response.status : '?') + ').');
    }

    try {
      return await response.json();
    } catch (error) {
      throw fbError('RPC_ERROR', 'Файл ' + path + ' содержит некорректный JSON.');
    }
  }

  async function loadOnce() {
    var abiRaw = await fetchJson('config/abi.json');
    var contract = await fetchJson('config/contract.json');

    var abi = null;
    if (Array.isArray(abiRaw)) {
      abi = abiRaw;
    } else if (abiRaw && Array.isArray(abiRaw.abi)) {
      abi = abiRaw.abi; // на случай экспорта полного Hardhat-артефакта
    }

    if (!abi || !abi.length) {
      throw fbError('NO_CONTRACT_CONFIG', 'ABI контракта не найден: frontend/config/abi.json пуст или имеет неверный формат.');
    }

    if (!contract || typeof contract !== 'object') {
      throw fbError('NO_CONTRACT_CONFIG', 'frontend/config/contract.json имеет неверный формат.');
    }

    var address = String(contract.address || '').trim();
    if (!ADDRESS_RE.test(address) || ZERO_ADDRESS.test(address)) {
      throw fbError('NO_CONTRACT_CONFIG', 'Контракт ещё не задеплоен: в frontend/config/contract.json указан нулевой адрес.');
    }

    var chainId = Number(contract.chainId);
    if (!Number.isFinite(chainId) || chainId <= 0) {
      throw fbError('NO_CONTRACT_CONFIG', 'frontend/config/contract.json не содержит корректного chainId.');
    }

    return {
      abi: abi,
      network: String(contract.network || ''),
      chainId: chainId,
      address: address,
      deployTxHash: contract.deployTxHash || null
    };
  }

  function load() {
    if (!CACHE) {
      CACHE = loadOnce();
      // При ошибке сбрасываем кеш, чтобы можно было повторить загрузку.
      CACHE.catch(function () {
        CACHE = null;
      });
    }
    return CACHE;
  }

  function clearCache() {
    CACHE = null;
  }

  global.configLoader = {
    load: load,
    clearCache: clearCache
  };
})(typeof window !== 'undefined' ? window : globalThis);
