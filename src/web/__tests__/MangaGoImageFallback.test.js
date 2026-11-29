// MangaGo.mjs is an ES module (and mostly obfuscated), which Jest cannot require.
// Instead, `_fetchImage` and `FALLBACK_IMAGE_HOST` are pulled out of the source with acorn and
// evaluated in a VM sandbox with a stub `fetch`. (HAKU-0055)

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const acorn = require('acorn');

const DEAD = 'https://iwebnt.mangapicgallery.com/r/newpiclink/series/22/page.png';
const MIRROR = 'https://iweb13.mangapicgallery.com/r/newpiclink/series/22/page.png';

/**
 * Builds a sandboxed object exposing the shipped `_fetchImage` method, backed by `responder`.
 */
function loadFetchImage(responder) {
    const source = fs.readFileSync(path.resolve(__dirname, '../mjs/connectors/MangaGo.mjs'), 'utf8');
    const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    let constant, method;
    (function walk(node) {
        if (!node || typeof node.type !== 'string') {
            return;
        }
        if (node.type === 'VariableDeclaration' && node.declarations[0].id.name === 'FALLBACK_IMAGE_HOST') {
            constant = source.slice(node.start, node.end);
        }
        if (node.type === 'MethodDefinition' && !node.computed && node.key.name === '_fetchImage') {
            method = source.slice(node.start, node.end);
        }
        for (const value of Object.values(node)) {
            Array.isArray(value) ? value.forEach(walk) : walk(value);
        }
    })(ast);
    if (!constant || !method) {
        throw new Error('AST walk did not find FALLBACK_IMAGE_HOST or _fetchImage in MangaGo.mjs - source structure may have changed');
    }
    const requested = [];
    const fetch = async href => {
        requested.push(href);
        return responder(href);
    };
    const instance = vm.runInNewContext(`${constant}; new (class { constructor() { this.requestOptions = {}; } ${method} })()`, { fetch, URL });
    return { instance, requested };
}

const ok = () => ({ status: 200, statusText: 'OK' });
const badGateway = () => ({ status: 502, statusText: 'Bad Gateway' });

describe('MangaGo._fetchImage', () => {
    it('returns the original response without touching the fallback host', async () => {
        const { instance, requested } = loadFetchImage(ok);
        expect((await instance._fetchImage(new URL(DEAD))).status).toBe(200);
        expect(requested).toEqual([DEAD]);
    });

    it('retries the same path on the fallback host after a bad status', async () => {
        const { instance, requested } = loadFetchImage(href => href === DEAD ? badGateway() : ok());
        expect((await instance._fetchImage(new URL(DEAD))).status).toBe(200);
        expect(requested).toEqual([DEAD, MIRROR]);
    });

    it('retries on the fallback host after a dropped connection', async () => {
        const { instance, requested } = loadFetchImage(href => {
            if (href === DEAD) {
                throw new TypeError('Failed to fetch');
            }
            return ok();
        });
        expect((await instance._fetchImage(new URL(DEAD))).status).toBe(200);
        expect(requested).toEqual([DEAD, MIRROR]);
    });

    it('rethrows the original failure when the fallback also fails', async () => {
        const { instance } = loadFetchImage(href => href === DEAD ? badGateway() : { status: 404, statusText: 'Not Found' });
        await expect(instance._fetchImage(new URL(DEAD))).rejects.toThrow('status: 502');
    });

    it('does not retry hosts outside mangapicgallery', async () => {
        const blogspot = 'https://1.bp.blogspot.com/image.png';
        const { instance, requested } = loadFetchImage(badGateway);
        await expect(instance._fetchImage(new URL(blogspot))).rejects.toThrow('status: 502');
        expect(requested).toEqual([blogspot]);
    });

    it('does not retry when already on the fallback host', async () => {
        const { instance, requested } = loadFetchImage(badGateway);
        await expect(instance._fetchImage(new URL(MIRROR))).rejects.toThrow('status: 502');
        expect(requested).toEqual([MIRROR]);
    });
});
