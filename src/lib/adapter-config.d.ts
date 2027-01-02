// Augment the globally declared type ioBroker.AdapterConfig
declare global {
    namespace ioBroker {
        /** One Gotify application: its token and the alias that scripts and Blockly use to select it */
        interface GotifyToken {
            alias: string;
            token: string;
            isDefault?: boolean;
        }
        interface AdapterConfig {
            url: string;
            /** Token of the single application of older versions; moved into `tokens` on the first start */
            token?: string;
            tokens?: GotifyToken[];
            timeout?: number;
        }
    }
}

// this is required so the above AdapterConfig is found by TypeScript / type checking
export {};
