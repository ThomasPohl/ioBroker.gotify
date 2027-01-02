"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var utils = __toESM(require("@iobroker/adapter-core"));
var import_axios = __toESM(require("axios"));
var import_help = require("./lib/help");
const NOT_GOTIFY = "Unexpected response, the URL does not seem to belong to a Gotify server";
const DEFAULT_TIMEOUT_MS = 5e3;
const MAX_TIMEOUT_MS = 2147483647;
const MAX_SEND_RETRIES = 2;
const INITIAL_RETRY_DELAY_MS = 500;
class GotifyError extends Error {
}
class Gotify extends utils.Adapter {
  constructor(options = {}) {
    super({
      ...options,
      name: "gotify"
    });
    this.unloaded = false;
    this.pendingRetryWaits = /* @__PURE__ */ new Map();
    this.on("ready", this.onReady.bind(this));
    this.on("message", this.onMessage.bind(this));
    this.on("unload", this.onUnload.bind(this));
  }
  /**
   * Is called when databases are connected and adapter received configuration.
   */
  async onReady() {
    await this.setState("info.connection", false, true);
    if (this.config.token && (!this.supportsFeature || !this.supportsFeature("ADAPTER_AUTO_DECRYPT_NATIVE"))) {
      this.config.token = this.decrypt(this.config.token);
    }
    await this.encryptPrivateKeyIfNeeded();
    if (this.config.url && this.config.token) {
      try {
        const response = await import_axios.default.get(
          `${this.config.url.replace(/\/+$/, "")}/health`,
          this.getRequestOptions("GET")
        );
        if (typeof response.data?.health !== "string") {
          throw new GotifyError(NOT_GOTIFY);
        }
        await this.setState("info.connection", true, true);
        this.log.info("Gotify adapter configured");
      } catch (error) {
        const errorMessage = this.getSafeErrorMessage(error);
        await this.setState("info.lastError", errorMessage, true);
        this.log.warn(`Could not connect to Gotify server: ${errorMessage}`);
      }
    } else {
      this.log.warn("Gotify adapter not configured");
    }
  }
  async encryptPrivateKeyIfNeeded() {
    const instanceId = `system.adapter.${this.name}.${this.instance}`;
    const instanceObject = await this.getForeignObjectAsync(instanceId);
    const storedToken = instanceObject?.native?.token;
    if (instanceObject && typeof storedToken === "string" && storedToken.length > 0 && !storedToken.startsWith("$/aes") && // With an old system secret js-controller encrypts without the prefix. Then an encrypted token cannot be
    // told from plain text, and encrypting it again would destroy it.
    this.encrypt(storedToken).startsWith("$/aes")) {
      instanceObject.native.token = this.encrypt(storedToken);
      await this.extendForeignObjectAsync(instanceId, instanceObject);
      this.log.info("Gotify token is now stored encrypted");
    }
  }
  /**
   * Is called when adapter shuts down - callback has to be called under any circumstances!
   *
   * @param callback Callback to be called after shutdown
   */
  onUnload(callback) {
    try {
      this.unloaded = true;
      for (const [timer, cancel] of [...this.pendingRetryWaits]) {
        clearTimeout(timer);
        cancel();
      }
      this.pendingRetryWaits.clear();
      callback();
    } catch (e) {
      this.log.error(`Error during unload: ${JSON.stringify(e)}`);
      callback();
    }
  }
  async onMessage(obj) {
    if (typeof obj === "object" && obj.command === "help") {
      if (obj.callback) {
        this.sendTo(obj.from, obj.command, { help: import_help.HELP, commands: import_help.COMMANDS }, obj.callback);
      }
      return;
    }
    if (typeof obj === "object" && obj.message) {
      if (obj.command === "send") {
        const sent = await this.sendMessage(obj.message);
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, { sent }, obj.callback);
        }
      } else if (obj.command === "sendNotification") {
        await this.processNotification(obj);
      }
    }
  }
  async processNotification(obj) {
    let sent = false;
    try {
      sent = await this.sendMessage(this.formatNotification(obj.message));
    } catch {
      sent = false;
      await this.setState("info.lastError", "Unexpected error", true);
    }
    if (obj.callback) {
      this.sendTo(obj.from, "sendNotification", { sent }, obj.callback);
    }
  }
  formatNotification(notification) {
    const instances = notification.category.instances;
    const readableInstances = Object.entries(instances).map(
      ([instance, entry]) => `${instance.substring("system.adapter.".length)}: ${this.getLatestMessage(entry.messages)}`
    );
    const text = [notification.category.description, `${notification.host}:`, ...readableInstances].join("\n");
    return {
      message: text,
      title: notification.category.name,
      priority: this.getPriority(notification.category.severity),
      contentType: "text/plain"
    };
  }
  getPriority(severity) {
    switch (severity) {
      case "notify":
        return 1;
      case "info":
        return 4;
      case "alert":
        return 10;
      default:
        return 4;
    }
  }
  async sendMessage(message) {
    const token = message.token || this.config.token;
    if (!this.config.url || !token) {
      await this.setState("info.connection", false, true);
      await this.setState("info.lastError", "Gotify is not configured", true);
      this.log.error("Cannot send notification while Gotify is not configured");
      return false;
    }
    const text = this.toText(message.message);
    if (!text) {
      await this.setState("info.lastError", "Message is empty", true);
      this.log.error("Cannot send notification: the message is empty");
      return false;
    }
    const url = `${this.config.url.replace(/\/+$/, "")}/message`;
    const payload = {
      title: this.toText(message.title),
      message: text,
      priority: this.toPriority(message.priority),
      extras: {
        "client::display": {
          contentType: message.contentType
        }
      }
    };
    let lastError;
    for (let attempt = 0; attempt <= MAX_SEND_RETRIES; attempt++) {
      try {
        const response = await import_axios.default.post(url, payload, {
          ...this.getRequestOptions("POST"),
          headers: { "X-Gotify-Key": token }
        });
        if (typeof response.data?.id !== "number") {
          throw new GotifyError(NOT_GOTIFY);
        }
        await this.setState("info.connection", true, true);
        await this.setState("info.lastSuccess", Date.now(), true);
        await this.setState("info.lastError", "", true);
        this.log.debug("Successfully sent message to gotify");
        return true;
      } catch (error) {
        lastError = error;
        if (attempt < MAX_SEND_RETRIES && this.isRetryableError(error)) {
          const delayMs = INITIAL_RETRY_DELAY_MS * 2 ** attempt;
          this.log.debug(
            `Sending message to gotify failed (${this.getSafeErrorMessage(error)}), retrying in ${delayMs} ms`
          );
          if (await this.waitForRetry(delayMs)) {
            continue;
          }
          return false;
        }
        break;
      }
    }
    const errorMessage = this.getSafeErrorMessage(lastError);
    await this.setState("info.connection", this.isRejectedMessage(lastError), true);
    await this.setState("info.lastError", errorMessage, true);
    this.log.error(`Error while sending message to gotify: ${errorMessage}`);
    return false;
  }
  /**
   * Follows redirects only if the request still reaches the configured host with the same method. Otherwise the
   * token would be sent to another server, or a POST would silently become a GET (HTTP 301 and 302).
   *
   * @param method HTTP method of the request
   */
  getRequestOptions(method) {
    const { hostname } = new URL(this.config.url);
    return {
      timeout: this.getRequestTimeout(),
      beforeRedirect: (options) => {
        if (new URL(options.href).hostname !== hostname || options.method !== method) {
          throw new Error("Redirect refused");
        }
      }
    };
  }
  getRequestTimeout() {
    const timeout = Math.round(Number(this.config.timeout));
    if (Number.isFinite(timeout) && timeout > 0 && timeout <= MAX_TIMEOUT_MS) {
      return timeout;
    }
    return DEFAULT_TIMEOUT_MS;
  }
  isRetryableError(error) {
    if (!import_axios.default.isAxiosError(error) || error.code === "ERR_FR_REDIRECTION_FAILURE" || import_axios.default.isCancel(error)) {
      return false;
    }
    if (error.response) {
      return error.response.status >= 500 && error.response.status < 600;
    }
    return true;
  }
  waitForRetry(delayMs) {
    if (this.unloaded) {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingRetryWaits.delete(timer);
        resolve(!this.unloaded);
      }, delayMs);
      this.pendingRetryWaits.set(timer, () => resolve(false));
    });
  }
  toText(value) {
    if (value === void 0 || value === null) {
      return void 0;
    }
    return typeof value === "string" ? value : JSON.stringify(value);
  }
  toPriority(value) {
    if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) {
      return void 0;
    }
    const priority = Math.round(Number(value));
    return Number.isFinite(priority) ? priority : void 0;
  }
  isRejectedMessage(error) {
    return import_axios.default.isAxiosError(error) && error.response?.status === 400;
  }
  getSafeErrorMessage(error) {
    if (error instanceof GotifyError) {
      return error.message;
    }
    if (import_axios.default.isAxiosError(error)) {
      if (error.response) {
        return `HTTP ${error.response.status}`;
      }
      if (error.code === "ERR_FR_REDIRECTION_FAILURE") {
        return "The server redirects the request, please correct the URL in the settings";
      }
      return error.code || "Network error";
    }
    return "Unexpected error";
  }
  getLatestMessage(messages) {
    const latestMessage = messages.sort((a, b) => a.ts < b.ts ? 1 : -1)[0];
    return `${new Date(latestMessage.ts).toLocaleString()} ${latestMessage.message}`;
  }
}
if (require.main !== module) {
  module.exports = (options) => new Gotify(options);
} else {
  (() => new Gotify())();
}
//# sourceMappingURL=main.js.map
