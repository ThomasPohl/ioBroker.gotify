import axios from 'axios';
import { expect } from 'chai';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import proxyquire from 'proxyquire';
import * as sinon from 'sinon';
import { COMMANDS, HELP } from './lib/help';

class MockAdapter {
    public config: { url: string; token: string };
    public name = 'gotify';
    public instance = 0;
    public log = {
        debug: sinon.stub(),
        info: sinon.stub(),
        warn: sinon.stub(),
        error: sinon.stub(),
    };
    public setState = sinon.stub().resolves();
    public getForeignObjectAsync = sinon.stub().resolves(null);
    public extendForeignObjectAsync = sinon.stub().resolves();
    public sendTo = sinon.stub();
    public decrypt = sinon.stub().callsFake((value: string) => value);
    public encrypt = sinon.stub().callsFake((value: string) => `$/aes-${value}`);
    public supportsFeature = sinon.stub().returns(true);
    public on = sinon.stub();

    public constructor(options: { config?: { url: string; token: string } }) {
        this.config = options.config ?? { url: 'https://gotify.example.com', token: 'test-token-123' };
    }
}

const createAdapter: (options?: { config?: { url: string; token: string } }) => any = proxyquire.noCallThru()(
    './main',
    {
        '@iobroker/adapter-core': { Adapter: MockAdapter },
    },
);

describe('Gotify adapter', () => {
    let axiosPostStub: sinon.SinonStub;
    let axiosGetStub: sinon.SinonStub;

    beforeEach(() => {
        axiosPostStub = sinon.stub(axios, 'post').resolves({ data: { id: 1 } });
        axiosGetStub = sinon.stub(axios, 'get').resolves({ data: { health: 'green', database: 'green' } });
    });

    afterEach(() => {
        axiosPostStub.restore();
        axiosGetStub.restore();
    });

    it('sends the token in the auth header and awaits successful delivery', async () => {
        const adapter = createAdapter();
        const sent = await adapter.sendMessage({ title: 'Test', message: 'Hello', priority: 5 });

        expect(sent).to.equal(true);
        expect(axiosPostStub.firstCall.args[0]).to.equal('https://gotify.example.com/message');
        expect(axiosPostStub.firstCall.args[1]).not.to.have.property('token');
        expect(axiosPostStub.firstCall.args[2]).to.deep.include({
            timeout: 1000,
            headers: { 'X-Gotify-Key': 'test-token-123' },
        });
        expect(adapter.setState.calledWith('info.lastSuccess', sinon.match.number, true)).to.equal(true);
        expect(adapter.setState.calledWith('info.lastError', '', true)).to.equal(true);
    });

    it('does not expose a failed request token in logs or the URL', async () => {
        const customToken = 'custom-token-456';
        const adapter = createAdapter();
        axiosPostStub.rejects({ isAxiosError: true, response: { status: 401 } });

        const sent = await adapter.sendMessage({ message: 'Hello', token: customToken });

        expect(sent).to.equal(false);
        expect(axiosPostStub.firstCall.args[0]).not.to.include(customToken);
        expect(adapter.log.error.firstCall.args.join(' ')).not.to.include(customToken);
        expect(adapter.setState.calledWith('info.lastError', 'HTTP 401', true)).to.equal(true);
    });

    it('migrates a plaintext token without replacing the runtime token', async () => {
        const adapter = createAdapter({ config: { url: 'https://gotify.example.com', token: 'plain-token' } });
        const instanceObject = { native: { token: 'plain-token' } };
        adapter.getForeignObjectAsync.resolves(instanceObject);

        await adapter.encryptPrivateKeyIfNeeded();

        expect(adapter.config.token).to.equal('plain-token');
        expect(instanceObject.native.token).to.equal('$/aes-plain-token');
        expect(adapter.extendForeignObjectAsync.calledOnce).to.equal(true);
    });

    it('does not encrypt the token again with an old system secret', async () => {
        const adapter = createAdapter();
        adapter.encrypt.callsFake((value: string) => `xor-${value}`);
        adapter.getForeignObjectAsync.resolves({ native: { token: 'xor-encrypted-token' } });

        await adapter.encryptPrivateKeyIfNeeded();

        expect(adapter.extendForeignObjectAsync.called).to.equal(false);
    });

    it('converts numbers and booleans to the types Gotify expects', async () => {
        const adapter = createAdapter();

        await adapter.sendMessage({ message: 21.5, title: 5, priority: '8' });
        await adapter.sendMessage({ message: false, priority: '' });
        await adapter.sendMessage({ message: 0, priority: 0 });

        expect(axiosPostStub.args.map(args => args[1].message)).to.deep.equal(['21.5', 'false', '0']);
        expect(axiosPostStub.args.map(args => args[1].priority)).to.deep.equal([8, undefined, 0]);
        expect(axiosPostStub.firstCall.args[1].title).to.equal('5');
    });

    it('does not send an empty message', async () => {
        const adapter = createAdapter();

        expect(await adapter.sendMessage({ title: 'Test' })).to.equal(false);
        expect(axiosPostStub.called).to.equal(false);
        expect(adapter.setState.calledWith('info.lastError', 'Message is empty', true)).to.equal(true);
    });

    it('keeps the connection when the server rejects a message', async () => {
        const adapter = createAdapter();
        axiosPostStub.rejects({ isAxiosError: true, response: { status: 400 } });

        expect(await adapter.sendMessage({ message: 'Hello' })).to.equal(false);
        expect(adapter.setState.calledWith('info.connection', true, true)).to.equal(true);
        expect(adapter.setState.calledWith('info.lastError', 'HTTP 400', true)).to.equal(true);
    });

    it('does not report success when the server is not Gotify', async () => {
        const adapter = createAdapter();
        axiosPostStub.resolves({ data: '<html></html>' });
        axiosGetStub.resolves({ data: '<html></html>' });

        expect(await adapter.sendMessage({ message: 'Hello' })).to.equal(false);
        await adapter.onReady();

        expect(adapter.setState.calledWith('info.connection', true, true)).to.equal(false);
        expect(adapter.setState.calledWith('info.lastError', sinon.match('Unexpected response'), true)).to.equal(true);
    });

    describe('redirects', () => {
        const servers: http.Server[] = [];
        const listen = async (handler: http.RequestListener): Promise<number> => {
            const server = http.createServer(handler);
            servers.push(server);
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
            return (server.address() as AddressInfo).port;
        };

        beforeEach(() => axiosPostStub.restore());
        afterEach(() => servers.splice(0).forEach(server => server.close()));

        const sendVia = async (
            status: number,
            host: string,
        ): Promise<{ sent: boolean; adapter: any; hits: number }> => {
            let hits = 0;
            const target = await listen((_req, res) => {
                hits++;
                res.setHeader('Content-Type', 'application/json');
                res.end('{"id":1}');
            });
            const source = await listen((req, res) => {
                res.writeHead(status, { Location: `http://${host}:${target}${req.url}` });
                res.end();
            });
            const adapter = createAdapter({ config: { url: `http://127.0.0.1:${source}`, token: 'secret' } });
            const sent = await adapter.sendMessage({ message: 'Hello' });
            return { sent, adapter, hits };
        };

        it('follows a redirect that keeps host and method', async () => {
            expect(await sendVia(308, '127.0.0.1')).to.include({ sent: true, hits: 1 });
        });

        for (const [name, status, host] of [
            ['to another host', 308, 'localhost'],
            ['that turns the POST into a GET', 301, '127.0.0.1'],
        ] as const) {
            it(`does not follow a redirect ${name}`, async () => {
                const { sent, adapter, hits } = await sendVia(status, host);

                expect(sent).to.equal(false);
                expect(hits).to.equal(0);
                expect(adapter.setState.calledWith('info.lastError', sinon.match('redirects'), true)).to.equal(true);
            });
        }
    });

    it('reports send completion in the message callback', async () => {
        const adapter = createAdapter();
        axiosPostStub.rejects(new Error('Network Error'));

        await adapter.onMessage({
            command: 'send',
            message: { title: 'Test', message: 'Hello' },
            from: 'javascript.0',
            callback: 1,
        });

        expect(adapter.sendTo.firstCall.args[2]).to.deep.equal({ sent: false });
    });

    it('answers help also without a configured server', async () => {
        const adapter = createAdapter({ config: { url: '', token: '' } });

        await adapter.onMessage({ command: 'help', message: {}, from: 'javascript.0', callback: 1 });

        expect(adapter.sendTo.firstCall.args[2]).to.deep.equal({ help: HELP, commands: COMMANDS });
        expect(axiosPostStub.called).to.equal(false);
    });

    it('lists in help exactly the commands onMessage answers', () => {
        const source = fs.readFileSync(path.join(__dirname, 'main.ts'), 'utf8');
        const handler = source.slice(
            source.indexOf('private async onMessage('),
            source.indexOf('private async processNotification('),
        );
        const answered = [...new Set([...handler.matchAll(/obj\.command === '([^']+)'/g)].map(m => m[1]))];
        const names = COMMANDS.map(c => c.command);

        expect(new Set(names).size).to.equal(names.length);
        expect([...names].sort()).to.deep.equal(answered.sort());
        for (const { command, write } of COMMANDS) {
            expect(write, command).to.equal(command !== 'help');
            if (command !== 'help') {
                expect(HELP).to.include(`- ${command}`);
            }
        }
        for (const line of HELP.split('\n')) {
            expect(line.length, line).to.be.at.most(120);
        }
    });

    it('formats notification-manager messages without leading whitespace', async () => {
        const adapter = createAdapter();

        await adapter.onMessage({
            command: 'sendNotification',
            message: {
                host: 'system.host.iobroker',
                category: {
                    severity: 'alert',
                    name: 'Disk space',
                    description: 'Low disk space',
                    instances: {
                        'system.adapter.admin.0': {
                            messages: [
                                { ts: 1, message: 'older' },
                                { ts: 2, message: 'newer' },
                            ],
                        },
                    },
                },
            },
            from: 'system.host.iobroker',
            callback: 1,
        });

        const body = axiosPostStub.firstCall.args[1];
        const lines = body.message.split('\n');
        expect(body.title).to.equal('Disk space');
        expect(body.priority).to.equal(10);
        expect(lines[0]).to.equal('Low disk space');
        expect(lines[1]).to.equal('system.host.iobroker:');
        expect(lines[2]).to.match(/^admin\.0: .* newer$/);
        expect(lines).to.have.length(3);
        expect(adapter.sendTo.firstCall.args[2]).to.deep.equal({ sent: true });
    });

    it('checks server availability without logging the configured token', async () => {
        const adapter = createAdapter();

        await adapter.onReady();

        expect(axiosGetStub.firstCall.args[0]).to.equal('https://gotify.example.com/health');
        expect(adapter.setState.firstCall.args).to.deep.equal(['info.connection', false, true]);
        expect(adapter.setState.calledWith('info.connection', true, true)).to.equal(true);
        expect(JSON.stringify(adapter.log.debug.args)).not.to.include('test-token-123');
    });

    it('keeps the adapter status off when the health check fails', async () => {
        const adapter = createAdapter();
        axiosGetStub.rejects({ isAxiosError: true, response: { status: 503 } });

        await adapter.onReady();

        expect(adapter.setState.calledWith('info.connection', false, true)).to.equal(true);
        expect(adapter.setState.calledWith('info.connection', true, true)).to.equal(false);
        expect(adapter.setState.calledWith('info.lastError', 'HTTP 503', true)).to.equal(true);
    });
});
