/*
 * Created with @iobroker/create-adapter v1.32.0
 */

import * as utils from '@iobroker/adapter-core';
import axios from 'axios';
import { COMMANDS, HELP } from './lib/help';

interface GotifyMessage {
    message?: string;
    title?: string;
    priority?: number;
    contentType?: string;
    token?: string;
    alias?: string;
}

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
        await this.migrateLegacyToken();
        await this.encryptStoredTokensIfNeeded();
        if (this.config.url && this.getDefaultToken()) {
            try {
                await axios.get(`${this.config.url.replace(/\/+$/, '')}/health`, { timeout: 1000 });
                await this.setState('info.connection', true, true);
                this.log.info(`Gotify adapter configured with ${this.getTokens().length} token(s)`);
            } catch (error) {
                const errorMessage = this.getSafeErrorMessage(error);
                await this.setState('info.lastError', errorMessage, true);
                this.log.warn(`Could not connect to Gotify server: ${errorMessage}`);
            }
        } else {
            this.log.warn('Gotify adapter not configured');
        }
    }

    /**
     * Moves the single token of older versions into the token table as the default token "default".
     * `updateConfig` stores it encrypted (encryptedNative `tokens.token`); the controller restarts the instance.
     */
    private async migrateLegacyToken(): Promise<void> {
        const legacyToken = this.config.token;
        if (!legacyToken || this.getTokens().length > 0) {
            return;
        }
        const tokens: ioBroker.GotifyToken[] = [{ alias: 'default', token: legacyToken, isDefault: true }];
        try {
            await this.updateConfig({ tokens, token: '' });
            this.config.tokens = tokens;
            this.config.token = '';
            this.log.info('Moved the token of the settings into the token table with the alias "default"');
        } catch (error) {
            // the legacy token keeps working until the migration succeeds
            this.log.warn(`Could not move the token into the token table: ${(error as Error)?.message ?? error}`);
        }
    }

    /**
     * Safety net for tokens that were stored as plain text, e.g. with `iobroker object set` of an old js-controller:
     * the controller would decrypt the plain text on the next start and the token would be garbage.
     * Admin stores them encrypted itself.
     */
    private async encryptStoredTokensIfNeeded(): Promise<void> {
        const instanceId = `system.adapter.${this.name}.${this.instance}`;
        const instanceObject = await this.getForeignObjectAsync(instanceId);
        if (!instanceObject?.native) {
            return;
        }
        const isPlain = (value: unknown): value is string =>
            typeof value === 'string' && value.length > 0 && !value.startsWith('$/aes');
        let changed = false;

        if (isPlain(instanceObject.native.token)) {
            this.config.token = instanceObject.native.token;
            instanceObject.native.token = this.encrypt(instanceObject.native.token);
            changed = true;
        }
        const storedTokens = instanceObject.native.tokens;
        if (Array.isArray(storedTokens)) {
            storedTokens.forEach((entry: Partial<ioBroker.GotifyToken> | null, i: number) => {
                if (entry && isPlain(entry.token)) {
                    const runtimeEntry = this.config.tokens?.[i];
                    if (runtimeEntry) {
                        // the controller "decrypted" the plain text on start, use the stored value instead
                        runtimeEntry.token = entry.token;
                    }
                    entry.token = this.encrypt(entry.token);
                    changed = true;
                }
            });
        }
        if (changed) {
            await this.extendForeignObjectAsync(instanceId, instanceObject);
            this.log.info('Gotify tokens are now stored encrypted');
        }
    }

    /** The configured tokens that have a value */
    private getTokens(): ioBroker.GotifyToken[] {
        if (!Array.isArray(this.config.tokens)) {
            return [];
        }
        return this.config.tokens.filter(entry => entry && typeof entry.token === 'string' && entry.token);
    }

    /** The token marked as default, else the first one, else the single token of older versions */
    private getDefaultToken(): string | undefined {
        const tokens = this.getTokens();
        return (tokens.find(entry => entry.isDefault) ?? tokens[0])?.token || this.config.token || undefined;
    }

    /**
     * The token a message is sent with: its own token, else the one of its alias, else the default token
     *
     * @param message the message to send
     */
    private resolveToken(message: GotifyMessage): { token?: string; error?: string } {
        if (message.token) {
            return { token: message.token };
        }
        if (message.alias) {
            const alias = String(message.alias).trim().toLowerCase();
            const entry = this.getTokens().find(t => (t.alias || '').trim().toLowerCase() === alias);
            if (!entry) {
                return { error: `Unknown token alias "${message.alias}"` };
            }
            return { token: entry.token };
        }
        const token = this.getDefaultToken();
        return token ? { token } : { error: 'Gotify is not configured' };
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
            priority: this.getPriority(notification.severity),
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
        const { token, error } = this.resolveToken(message);
        if (!this.config.url || !token) {
            const reason = (this.config.url && error) || 'Gotify is not configured';
            await this.setState('info.lastError', reason, true);
            if (reason === 'Gotify is not configured') {
                await this.setState('info.connection', false, true);
                this.log.error('Cannot send notification while Gotify is not configured');
            } else {
                this.log.error(`Cannot send notification: ${reason}`);
            }
            return false;
        }
        try {
            await axios.post(
                `${this.config.url.replace(/\/+$/, '')}/message`,
                {
                    title: message.title,
                    message: message.message,
                    priority: message.priority,
                    extras: {
                        'client::display': {
                            contentType: message.contentType,
                        },
                    },
                },
                {
                    timeout: 1000,
                    headers: { 'X-Gotify-Key': token },
                },
            );
            await this.setState('info.connection', true, true);
            await this.setState('info.lastSuccess', Date.now(), true);
            await this.setState('info.lastError', '', true);
            this.log.debug('Successfully sent message to gotify');
            return true;
        } catch (error) {
            const errorMessage = this.getSafeErrorMessage(error);
            await this.setState('info.connection', false, true);
            await this.setState('info.lastError', errorMessage, true);
            this.log.error(`Error while sending message to gotify: ${errorMessage}`);
            return false;
        }
    }

    private getSafeErrorMessage(error: unknown): string {
        if (axios.isAxiosError(error)) {
            if (error.response) {
                return `HTTP ${error.response.status}`;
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
