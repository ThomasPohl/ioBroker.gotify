'use strict';
/*global Blockly:true */
/*global main:true */

/// --- SendTo gotify --------------------------------------------------
Blockly.Words['gotify'] = { en: 'gotify', de: 'gotify' };
Blockly.Words['gotify_message'] = { en: 'message', de: 'Meldung' };
Blockly.Words['gotify_title'] = { en: 'title (optional)', de: 'Betreff (optional)' };
Blockly.Words['gotify_alias'] = { en: 'token alias (optional)', de: 'Token-Alias (optional)' };
Blockly.Words['gotify_priority'] = { en: 'priority', de: 'Priorität' };
Blockly.Words['gotify_prio_min'] = { en: 'minimum', de: 'Minimale Priorität' };
Blockly.Words['gotify_prio_low'] = { en: 'low', de: 'Niedrige Priorität' };
Blockly.Words['gotify_prio_default'] = { en: 'default', de: 'Normal' };
Blockly.Words['gotify_prio_high'] = { en: 'high priority', de: 'Hohe Priorität' };
Blockly.Words['gotify_prio_critical'] = { en: 'critical', de: 'Kritisch' };
Blockly.Words['gotify_format'] = { en: 'format', de: 'Format' };
Blockly.Words['gotify_format_text'] = { en: 'text', de: 'Text' };
Blockly.Words['gotify_format_markdown'] = { en: 'markdown', de: 'Markdown' };

Blockly.Words['gotify_anyInstance'] = { en: 'all instances', de: 'Alle Instanzen' };
Blockly.Words['gotify_tooltip'] = {
    en: 'Send message to gotify. Without a token alias the default token of the instance is used.',
    de: 'Sende eine Meldung über gotify. Ohne Token-Alias wird das Standard-Token der Instanz verwendet.',
};
Blockly.Words['gotify_help'] = {
    en: 'https://github.com/ThomasPohl/ioBroker.gotify/blob/main/README.md',
    de: 'https://github.com/ThomasPohl/ioBroker.gotify/blob/main/README.md',
};

Blockly.Sendto.blocks['gotify'] =
    '<block type="gotify">' +
    '     <value name="INSTANCE">' +
    '     </value>' +
    '     <value name="MESSAGE">' +
    '         <shadow type="text">' +
    '             <field name="TEXT">text</field>' +
    '         </shadow>' +
    '     </value>' +
    '     <value name="FORMAT">' +
    '     </value>' +
    '     <value name="TITLE">' +
    '     </value>' +
    '     <value name="PRIORITY">' +
    '     </value>' +
    '     <value name="ALIAS">' +
    '     </value>' +
    '</block>';

Blockly.Blocks['gotify'] = {
    init: function () {
        var options = [[Blockly.Translate('gotify_anyInstance'), '']];
        if (typeof main !== 'undefined' && main.instances) {
            for (var i = 0; i < main.instances.length; i++) {
                var m = main.instances[i].match(/^system.adapter.gotify.(\d+)$/);
                if (m) {
                    var n = parseInt(m[1], 10);
                    options.push([`gotify.${n}`, `.${n}`]);
                }
            }
        }

        this.appendDummyInput('INSTANCE')
            .appendField(Blockly.Translate('gotify'))
            .appendField(new Blockly.FieldDropdown(options), 'INSTANCE');

        this.appendValueInput('MESSAGE').appendField(Blockly.Translate('gotify_message'));

        this.appendDummyInput('FORMAT')
            .appendField(Blockly.Translate('gotify_format'))
            .appendField(
                new Blockly.FieldDropdown([
                    [Blockly.Translate('gotify_format_text'), 'text/plain'],
                    [Blockly.Translate('gotify_format_markdown'), 'text/markdown'],
                ]),
                'FORMAT',
            );

        this.appendDummyInput('PRIORITY')
            .appendField(Blockly.Translate('gotify_priority'))
            .appendField(
                new Blockly.FieldDropdown([
                    [Blockly.Translate('gotify_prio_min'), '0'],
                    [Blockly.Translate('gotify_prio_low'), '1'],
                    [Blockly.Translate('gotify_prio_default'), '4'],
                    [Blockly.Translate('gotify_prio_high'), '8'],
                    [Blockly.Translate('gotify_prio_critical'), '10'],
                ]),
                'PRIORITY',
            );

        var input = this.appendValueInput('TITLE').setCheck('String').appendField(Blockly.Translate('gotify_title'));

        if (input.connection) {
            input.connection._optional = true;
        }

        var aliasInput = this.appendValueInput('ALIAS')
            .setCheck('String')
            .appendField(Blockly.Translate('gotify_alias'));

        if (aliasInput.connection) {
            aliasInput.connection._optional = true;
        }

        this.setInputsInline(false);
        this.setPreviousStatement(true, null);
        this.setNextStatement(true, null);

        this.setColour(Blockly.Sendto.HUE);
        this.setTooltip(Blockly.Translate('gotify_tooltip'));
        this.setHelpUrl(Blockly.Translate('gotify_help'));
    },
};

var gotifyGenerator = function (block) {
    var dropdown_instance = block.getFieldValue('INSTANCE');
    var message = Blockly.JavaScript.valueToCode(block, 'MESSAGE', Blockly.JavaScript.ORDER_ATOMIC);
    var text = '{\n';

    var priority = parseInt(block.getFieldValue('PRIORITY'), 10);
    if (!isNaN(priority)) {
        text += `   priority: ${priority},\n`;
    }

    var value = Blockly.JavaScript.valueToCode(block, 'TITLE', Blockly.JavaScript.ORDER_ATOMIC);
    if (value) {
        text += `   title: ${value},\n`;
    }

    var alias = Blockly.JavaScript.valueToCode(block, 'ALIAS', Blockly.JavaScript.ORDER_ATOMIC);
    if (alias) {
        text += `   alias: ${alias},\n`;
    }

    var format = block.getFieldValue('FORMAT');
    if (format) {
        text += `   contentType: '${format}',\n`;
    }

    text += `   message: ${message}\n`;

    text += '}';

    return `sendTo("gotify${dropdown_instance}", "send", ${text});\n`;
};

if (Blockly.JavaScript.forBlock) {
    Blockly.JavaScript.forBlock['gotify'] = gotifyGenerator;
} else {
    Blockly.JavaScript['gotify'] = gotifyGenerator;
}
