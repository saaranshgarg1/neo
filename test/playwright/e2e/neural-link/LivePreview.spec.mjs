import {test, expect} from '../../fixtures.mjs';

const EXAMPLE_URL = '/examples/code/livePreview/index.html';

/**
 * @summary Builds a new class with its own method and click handler, as an agent sends it to a live preview.
 * @param {Object} options
 * @param {String} options.label The word the button text uses.
 * @param {Number} options.power The exponent the method applies.
 * @returns {String}
 */
const source = ({label, power}) => `import Button from '../button/Base.mjs';
import Container from '../container/Base.mjs';

class PowerCounter extends Container {
    static config = {
        className: 'Neo.examples.code.livePreview.PowerCounter',
        items: [{
            module: Button,
            reference: 'button',
            text: '0 ${label} is 0',
            handler: 'up.onButtonClick'
        }]
    }

    count = 0

    onButtonClick() {
        this.count++;
        this.getReference('button').text = \`\${this.count} ${label} is \${this.count ** ${power}}\`
    }
}

export default Neo.setupClass(PowerCounter);
`;

/**
 * @summary Live Neural Link proof that an agent brings a new class into a running app through a live preview,
 * runs a changed version, and takes it back with undo.
 */
test.describe('Neural Link - LivePreview class source (e2e)', () => {
    test.setTimeout(90000);

    test('runs a new class, runs a changed one, and undo takes it back', async ({page, neuralLink}) => {
        await page.goto(EXAMPLE_URL);
        await page.waitForSelector('.neo-code-live-preview', {state: 'visible', timeout: 30000});

        const app  = await neuralLink.connectToApp('Neo.examples.code.livePreview'),
              pick = res => res?.[0]?.id ?? res?.components?.[0]?.id ?? res?.instances?.[0]?.id ?? res?.id ?? null;

        let containerId = pick(await app.findInstances({ntype: 'viewport'}, ['id']));

        if (!containerId) {
            containerId = pick(await app.findInstances({ntype: 'container'}, ['id']));
        }

        expect(containerId, 'could not resolve a target container id for the create').toBeTruthy();

        const previewId = `nl-live-preview-${Date.now()}`,
              button    = page.locator(`#${previewId} .neo-button`)
                  .filter({hasText: /^\d+ (squared|cubed) is \d+$/});

        const created = await app.createInstance({
            className: 'Neo.code.LivePreview',
            parentId : containerId,
            config   : {
                id        : previewId,
                activeView: 'preview',
                value     : source({label: 'squared', power: 2})
            }
        });

        expect(created).toEqual({id: previewId, className: 'Neo.code.LivePreview', parentId: containerId});

        await expect(button).toHaveText('0 squared is 0', {timeout: 15000});

        await button.click();
        await button.click();
        await button.click();
        await expect(button).toHaveText('3 squared is 9');

        await app.setProperties(previewId, {value: source({label: 'cubed', power: 3})});
        await expect(button).toHaveText('0 cubed is 0', {timeout: 15000});

        await button.click();
        await button.click();
        await expect(button).toHaveText('2 cubed is 8');

        const undo = await app.undo();

        expect(undo.undone, `undo returned: ${JSON.stringify(undo)}`).toBe(true);

        await expect(button).toHaveText('0 squared is 0', {timeout: 15000});
        await button.click();
        await expect(button).toHaveText('1 squared is 1');
    });
});
