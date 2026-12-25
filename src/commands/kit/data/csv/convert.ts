import { Messages } from '@salesforce/core';
import { Flags } from '@salesforce/sf-plugins-core';
import { JsonMap } from '@salesforce/ts-types';
import { CsvCommand, convertCsv, csvFlags } from '../../../../csv.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages(
  '@kitalive/sfdx-plugin',
  'data.csv.convert'
);

export default class CsvConvert extends CsvCommand<JsonMap[]> {
  public static readonly summary = messages.getMessage('summary');

  public static readonly examples = messages.getMessages('examples');

  public static readonly flags = {
    ...CsvCommand.flags,
    input: Flags.string({
      char: 'i',
      summary: messages.getMessage('flags.input.summary'),
    }),
    output: Flags.string({
      char: 'f',
      summary: messages.getMessage('flags.output.summary'),
    }),
    ...csvFlags,
    'target-org': Flags.optionalOrg(),
    'api-version': Flags.orgApiVersion(),
  };

  public async run(): Promise<JsonMap[]> {
    const { flags } = await this.parse(CsvConvert);

    this.org = flags['target-org'];
    this.conn = this.org?.getConnection(flags['api-version']);
    this.options = {
      input: flags.input,
      encoding: flags.encoding,
      delimiter: flags.delimiter,
      quote: flags.quote,
      skiplines: flags['skip-lines'],
      trim: flags.trim,
      mapping: flags.mapping,
      converter: flags.converter,
    };

    const rows = await convertCsv(this, this.options);
    if (flags.output) {
      await this.saveCsv(flags.output, rows);
    } else if (!this.jsonEnabled()) {
      await this.writeCsv(process.stdout, rows);
    }

    return rows;
  }
}
