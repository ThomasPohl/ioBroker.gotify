/*
 * Created with @iobroker/create-adapter v1.32.0
 */

import * as utils from '@iobroker/adapter-core';
import axios, { type AxiosRequestConfig } from 'axios';
import { COMMANDS, HELP } from './lib/help';

/** Values from scripts and Blockly can have any type, they are converted before sending */
interface GotifyMessage {
    message?: unknown;
    title?: unknown;
    priority?: unknown;
    contentType?: string;
    token?: string;
}

const NOT_GOTIFY = 'Unexpected response, the URL does not seem to belong to a Gotify server';

/** An error whose message is safe to show, it never contains tokens */
class GotifyError extends Error {}

class Gotify extends utils.Adapter {
    public constructor(options: Partial<utils.AdapterOptions> = {}) {
        super({
            ...options,
            name: 'gotify',
        });
        this.on('ready', this.onReady.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    /**
     * Is called when databases are connected and adapter received configuration.
     */
    private async onReady(): Promise<void> {
        await this.setState('info.connection', false, true);
        if (this.config.token && (!this.supportsFeature || !this.supportsFeature('ADAPTER_AUTO_DECRYPT_NATIVE'))) {
            this.config.token = this.decrypt(this.config.token);
        }
        await this.encryptPrivateKeyIfNeeded();
        if (this.config.url && this.config.token) {
            try {
                const response = await axios.get(
                    `${this.config.url.replace(/\/+$/, '')}/health`,
                    this.getRequestOptions('GET'),
                );
                if (typeof response.data?.health !== 'string') {
                    throw new GotifyError(NOT_GOTIFY);
                }
                await this.setState('info.connection', true, true);
                this.log.info('Gotify adapter configured');
            } catch (error) {
                const errorMessage = this.getSafeErrorMessage(error);
                await this.setState('info.lastError', errorMessage, true);
                this.log.warn(`Could not connect to Gotify server: ${errorMessage}`);
            }
        } else {
            this.log.warn('Gotify adapter not configured');
        }
    }

    private async encryptPrivateKeyIfNeeded(): Promise<void> {
        const instanceId = `system.adapter.${this.name}.${this.instance}`;
        const instanceObject = await this.getForeignObjectAsync(instanceId);
        const storedToken = instanceObject?.native?.token;
        if (
            instanceObject &&
            typeof storedToken === 'string' &&
            storedToken.length > 0 &&
            !storedToken.startsWith('$/aes') &&
            // With an old system secret js-controller encrypts without the prefix. Then an encrypted token cannot be
            // told from plain text, and encrypting it again would destroy it.
            this.encrypt(storedToken).startsWith('$/aes')
        ) {
            instanceObject.native.token = this.encrypt(storedToken);
            await this.extendForeignObjectAsync(instanceId, instanceObject);
            this.log.info('Gotify token is now stored encrypted');
        }
    }

    /**
     * Is called when adapter shuts down - callback has to be called under any circumstances!
     *
     * @param callback Callback to be called after shutdown
     */
    private onUnload(callback: () => void): void {
        try {
            callback();
        } catch (e) {
            this.log.error(`Error during unload: ${JSON.stringify(e)}`);
            callback();
        }
    }

    private async onMessage(obj: ioBroker.Message): Promise<void> {
        if (typeof obj === 'object' && obj.command === 'help') {
            // description of all commands for AI agents, also while Gotify is not reachable
            if (obj.callback) {
                this.sendTo(obj.from, obj.command, { help: HELP, commands: COMMANDS }, obj.callback);
            }
            return;
        }
        if (typeof obj === 'object' && obj.message) {
            if (obj.command === 'send') {
                const sent = await this.sendMessage(obj.message as GotifyMessage);
                if (obj.callback) {
                    this.sendTo(obj.from, obj.command, { sent }, obj.callback);
                }
            } else if (obj.command === 'sendNotification') {
                await this.processNotification(obj);
            }
        }
    }

    private async processNotification(obj: ioBroker.Message): Promise<void> {
        let sent = false;
        try {
            sent = await this.sendMessage(this.formatNotification(obj.message));
        } catch {
            sent = false;
            await this.setState('info.lastError', 'Unexpected error', true);
        }
        if (obj.callback) {
            this.sendTo(obj.from, 'sendNotification', { sent }, obj.callback);
        }
    }

    private formatNotification(notification: any): GotifyMessage {
        const instances = notification.category.instances as Record<string, any>;
        const readableInstances = Object.entries(instances).map(
            ([instance, entry]) =>
                `${instance.substring('system.adapter.'.length)}: ${this.getLatestMessage(entry.messages)}`,
        );

        const text = [notification.category.description, `${notification.host}:`, ...readableInstances].join('\n');

        return {
            message: text,
            title: notification.category.name,
            priority: this.getPriority(notification.category.severity),
            contentType: 'text/plain',
        };
    }

    private getPriority(severity: string): number {
        switch (severity) {
            case 'notify':
                return 1;
            case 'info':
                return 4;
            case 'alert':
                return 10;
            default:
                return 4;
        }
    }

    private async sendMessage(message: GotifyMessage): Promise<boolean> {
        const token = message.token || this.config.token;
        if (this.config.url && token) {
            const text = this.toText(message.message);
            if (!text) {
                await this.setState('info.lastError', 'Message is empty', true);
                this.log.error('Cannot send notification: the message is empty');
                return false;
            }
            try {
                const response = await axios.post(
                    `${this.config.url.replace(/\/+$/, '')}/message`,
                    {
                        title: this.toText(message.title),
                        message: text,
                        priority: this.toPriority(message.priority),
                        extras: {
                            'client::display': {
                                contentType: message.contentType,
                            },
                        },
                    },
                    {
                        ...this.getRequestOptions('POST'),
                        headers: { 'X-Gotify-Key': token },
                    },
                );
                if (typeof response.data?.id !== 'number') {
                    throw new GotifyError(NOT_GOTIFY);
                }
                await this.setState('info.connection', true, true);
                await this.setState('info.lastSuccess', Date.now(), true);
                await this.setState('info.lastError', '', true);
                this.log.debug('Successfully sent message to gotify');
                return true;
            } catch (error) {
                const errorMessage = this.getSafeErrorMessage(error);
                // a rejected message (HTTP 400) shows that the server is reachable
                await this.setState('info.connection', this.isRejectedMessage(error), true);
                await this.setState('info.lastError', errorMessage, true);
                this.log.error(`Error while sending message to gotify: ${errorMessage}`);
                return false;
            }
        } else {
            await this.setState('info.connection', false, true);
            await this.setState('info.lastError', 'Gotify is not configured', true);
            this.log.error('Cannot send notification while Gotify is not configured');
            return false;
        }
    }

    /**
     * Follows redirects only if the request still reaches the configured host with the same method. Otherwise the
     * token would be sent to another server, or a POST would silently become a GET (HTTP 301 and 302).
     *
     * @param method HTTP method of the request
     */
    private getRequestOptions(method: 'GET' | 'POST'): AxiosRequestConfig {
        const { hostname } = new URL(this.config.url);
        return {
            timeout: 1000,
            beforeRedirect: (options: Record<string, any>) => {
                if (new URL(options.href).hostname !== hostname || options.method !== method) {
                    throw new Error('Redirect refused');
                }
            },
        };
    }

    private toText(value: unknown): string | undefined {
        if (value === undefined || value === null) {
            return undefined;
        }
        return typeof value === 'string' ? value : JSON.stringify(value);
    }

    private toPriority(value: unknown): number | undefined {
        if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) {
            return undefined;
        }
        const priority = Math.round(Number(value));
        return Number.isFinite(priority) ? priority : undefined;
    }

    private isRejectedMessage(error: unknown): boolean {
        return axios.isAxiosError(error) && error.response?.status === 400;
    }

    private getSafeErrorMessage(error: unknown): string {
        if (error instanceof GotifyError) {
            return error.message;
        }
        if (axios.isAxiosError(error)) {
            if (error.response) {
                return `HTTP ${error.response.status}`;
            }
            if (error.code === 'ERR_FR_REDIRECTION_FAILURE') {
                // thrown by beforeRedirect
                return 'The server redirects the request, please correct the URL in the settings';
            }
            return error.code || 'Network error';
        }
        return 'Unexpected error';
    }

    private getLatestMessage(messages: any): string {
        const latestMessage = messages.sort((a: any, b: any) => (a.ts < b.ts ? 1 : -1))[0];

        return `${new Date(latestMessage.ts).toLocaleString()} ${latestMessage.message}`;
    }
}

if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new Gotify(options);
} else {
    // otherwise start the instance directly
    (() => new Gotify())();
}
