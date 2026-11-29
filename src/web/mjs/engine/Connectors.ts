import type { IConnector } from './IConnector';

type IPCBridge = {
    listen(channel: string, handler: (payload: unknown) => Promise<unknown>): void;
};

export default class Connectors {

    _list: IConnector[];

    constructor(ipc: IPCBridge) {
        ipc.listen('hakuneko:ipc:connector-protocol', this._onConnectorProtocolHandler.bind(this));
        this._list = [];
    }

    async _loadPlugins(uri: string): Promise<string[]> {
        try {
            let response = await fetch(uri);
            let data = await response.json() as string[];
            return data.filter(plugin => !plugin.startsWith('.') && plugin.endsWith('.mjs')).map(plugin => uri + plugin);
        } catch(error) {
            //console.warn(error);
            return [];
        }
    }

    async initialize(): Promise<void> {
        const systemPlugins = [
            '../connectors/system/BookmarkConnector.mjs',
            '../connectors/system/FolderConnector.mjs',
            '../connectors/system/ClipboardConnector.mjs'
        ];
        let userPlugins = await this._loadPlugins('hakuneko://plugins/');
        let internalPlugins = await this._loadPlugins('hakuneko://cache/mjs/connectors/');

        await this.register(systemPlugins);
        await this.register(userPlugins);
        await this.register(internalPlugins);

        this._registerCertBypassDomains();
    }

    /**
     * Collect domains from connectors that declare certBypass and send to main process.
     */
    _registerCertBypassDomains(): void {
        const bypassDomains = this._list
            .filter(c => c.certBypass && c.url)
            .map(c => {
                try {
                    return new URL(c.url).hostname;
                } catch {
                    return null;
                }
            })
            .filter(Boolean) as string[];

        if (bypassDomains.length > 0 && window.hakunekoAPI && window.hakunekoAPI.cert) {
            window.hakunekoAPI.cert.registerBypassDomains([...new Set(bypassDomains)]);
        }
    }

    get list(): IConnector[] {
        return this._list;
    }

    async register(files: string[]): Promise<void> {
        try {
            for(let file of files) {
                try {
                    let module = await import(file);
                    let connector = new module.default() as IConnector;
                    if(this._list.find(c => c.id === connector.id)) {
                        console.warn(`The connector "${connector.label}" with ID "${connector.id as string}" is already registered`);
                    } else {
                        this._list.push(connector);
                    }
                } catch(error) {
                    console.warn(`Failed to load connector "${file}"`, error);
                }
            }
            this._list.sort( ( a, b ) => {
                return a.label.toLowerCase() < b.label.toLowerCase() ? -1 : 1;
            } );
        } catch(error) {
            console.warn(`Failed to load connector`, error);
        }
    }

    /**
     * Resolves a `connector://` request to the connector's media buffer. Failures are returned as
     * `{ error }` (not thrown) so the main process can answer with a real HTTP error status and the
     * download reports the actual cause instead of a generic "Failed to fetch". (HAKU-0056)
     */
    async _onConnectorProtocolHandler(payload: unknown): Promise<unknown> {
        try {
            let uri = new URL((payload as { url: string }).url);
            const connector = this._list.find(connector => connector.id === uri.hostname);
            if (!connector) {
                return { error: `No connector found for "${uri.hostname}"` };
            }
            return await connector.handleConnectorURI(uri);
        } catch(error) {
            console.error(error);
            return { error: (error as Error)?.message || String(error) };
        }
    }
}
