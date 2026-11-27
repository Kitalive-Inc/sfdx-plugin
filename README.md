# @kitalive/sfdx-plugin

[![Version](https://img.shields.io/npm/v/@kitalive/sfdx-plugin.svg)](https://npmjs.org/package/@kitalive/sfdx-plugin)
[![License](https://img.shields.io/npm/l/@kitalive/sfdx-plugin.svg)](https://github.com/Kitalive-Inc/sfdx-plugin/blob/main/package.json)

## Install

```
sf plugins install @kitalive/sfdx-plugin
```

## Usage

<!-- usage -->
```sh-session
$ npm install -g @kitalive/sfdx-plugin
$ sf COMMAND
running command...
$ sf (--version)
@kitalive/sfdx-plugin/1.2.0 darwin-arm64 node-v26.13.1
$ sf --help [COMMAND]
USAGE
  $ sf COMMAND
...
```
<!-- usagestop -->

## Commands

<!-- commands -->
* [`sf kit cmdt generate records`](#sf-kit-cmdt-generate-records)
* [`sf kit data bulk delete`](#sf-kit-data-bulk-delete)
* [`sf kit data bulk insert`](#sf-kit-data-bulk-insert)
* [`sf kit data bulk query`](#sf-kit-data-bulk-query)
* [`sf kit data bulk update`](#sf-kit-data-bulk-update)
* [`sf kit data bulk upsert`](#sf-kit-data-bulk-upsert)
* [`sf kit data csv convert`](#sf-kit-data-csv-convert)
* [`sf kit flow deactivate`](#sf-kit-flow-deactivate)
* [`sf kit flow delete`](#sf-kit-flow-delete)
* [`sf kit flow generate`](#sf-kit-flow-generate)
* [`sf kit graphql editor`](#sf-kit-graphql-editor)
* [`sf kit graphql schema`](#sf-kit-graphql-schema)
* [`sf kit layout assignments deploy`](#sf-kit-layout-assignments-deploy)
* [`sf kit layout assignments retrieve`](#sf-kit-layout-assignments-retrieve)
* [`sf kit metadata dependencies`](#sf-kit-metadata-dependencies)
* [`sf kit object fields describe`](#sf-kit-object-fields-describe)
* [`sf kit object fields setup`](#sf-kit-object-fields-setup)
* [`sf kit script`](#sf-kit-script)
* [`sf kit script execute`](#sf-kit-script-execute)
* [`sf kit source delta`](#sf-kit-source-delta)
* [`sf kit source diff`](#sf-kit-source-diff)
* [`sf kit source edit-references`](#sf-kit-source-edit-references)

## `sf kit cmdt generate records`

Generate custom metadata records from a CSV file.

```
USAGE
  $ sf kit cmdt generate records -f <value> -t <value> [--json] [--flags-dir <value>] [-d <value>] [-i <value>]

FLAGS
  -d, --output-directory=<value>  [default: force-app/main/default/customMetadata] Directory for generated custom
                                  metadata records.
  -f, --csv-file=<value>          (required) Path to the input CSV file.
  -i, --input-directory=<value>   Directory containing custom metadata type object definitions. Defaults to the objects
                                  directory next to the output directory.
  -t, --type=<value>              (required) Custom metadata type API name, including the __mdt suffix.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  Generate records in the default output directory:

    $ sf kit cmdt generate records --csv-file config/my-metadata.csv --type MyType__mdt

  Generate records with custom input and output directories:

    $ sf kit cmdt generate records -i force-app/main/default/objects -d force-app/main/default/customMetadata -f \
      config/my-metadata.csv -t MyType__mdt
```

_See code: [src/commands/kit/cmdt/generate/records.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/cmdt/generate/records.ts)_

## `sf kit data bulk delete`

Bulk delete records by SOQL select query.

```
USAGE
  $ sf kit data bulk delete -o <value> [--json] [--flags-dir <value>] [-q <value>] [--query-file <value>] [--hard]
    [--concurrency-mode Serial|Parallel] [-s <value>] [-w <value>] [--api-version <value>]

FLAGS
  -o, --target-org=<value>         (required) Username or alias of the target org. Not required if the `target-org`
                                   configuration variable is already set.
  -q, --query=<value>              SOQL query to delete
  -s, --batch-size=<value>         [default: 10000] The batch size of the job
  -w, --wait=<value>               The number of minutes to wait for the command to complete before displaying the
                                   results
      --api-version=<value>        Override the api version used for api requests made by this command
      --concurrency-mode=<option>  [default: Parallel] The concurrency mode (Parallel or Serial) for the job
                                   <options: Serial|Parallel>
      --hard                       Perform a hard delete
      --query-file=<value>         SOQL query file to delete

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  Delete Opportunity records with CloseDate older than 2 years:

    $ sf kit data bulk delete -q "SELECT Id FROM Opportunity WHERE CloseDate < LAST_N_YEARS:2"

  Delete Opportunity records by SOQL file:

    $ sf kit data bulk delete --query-file ./path/to/Opportunity.soql
```

_See code: [src/commands/kit/data/bulk/delete.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/data/bulk/delete.ts)_

## `sf kit data bulk insert`

For information about CSV file formats, see [Prepare CSV Files](https://developer.salesforce.com/docs/atlas.en-us.api_asynch.meta/api_asynch/datafiles_csv_preparing.htm) in the Bulk API Developer Guide.

```
USAGE
  $ sf kit data bulk insert -s <value> -f <value> -o <value> [-r <value>] [-e <value>] [-d <value>] [-q <value>]
    [--skip-lines <value>] [--trim] [-m <value>] [-c <value>] [--set-null] [--convert-only] [--concurrency-mode
    Serial|Parallel] [--assignment-rule-id <value>] [--batch-size <value>] [-w <value>] [--api-version <value>]

FLAGS
  -c, --converter=<value>           The path of the script to convert CSV rows
  -d, --delimiter=<value>           [default: ,] The input CSV file delimiter
  -e, --encoding=<value>            [default: utf8] The input CSV file encoding
  -f, --csv-file=<value>            (required) The CSV file path that defines the records to insert
  -m, --mapping=<value>             The path of the JSON file that defines CSV column mappings
  -o, --target-org=<value>          (required) Username or alias of the target org. Not required if the `target-org`
                                    configuration variable is already set.
  -q, --quote=<value>               [default: "] The input CSV file quote character
  -r, --result-file=<value>         The CSV file path for writing the insert results
  -s, --sobject=<value>             (required) The SObject name to insert
  -w, --wait=<value>                The number of minutes to wait for the command to complete before displaying the
                                    results
      --api-version=<value>         Override the api version used for api requests made by this command
      --assignment-rule-id=<value>  The ID of a specific assignment rule to run for a case or a lead
      --batch-size=<value>          [default: 10000] The batch size of the job
      --concurrency-mode=<option>   [default: Parallel] The concurrency mode (Parallel or Serial) for the job
                                    <options: Serial|Parallel>
      --convert-only                Output converted.csv file and skip insert for debugging
      --set-null                    Set blank values as null values during insert operations (default: empty field
                                    values are ignored)
      --skip-lines=<value>          The number of lines to skip
      --trim                        Trim all white space from columns

DESCRIPTION
  For information about CSV file formats, see [Prepare CSV
  Files](https://developer.salesforce.com/docs/atlas.en-us.api_asynch.meta/api_asynch/datafiles_csv_preparing.htm) in
  the Bulk API Developer Guide.

  When waiting for results, command output and JSON include the first 100 failed records. Use --result-file to save
  every result row. A converter finish hook processes all input rows in memory.

EXAMPLES
  Insert Account records with mapping.json:

    $ sf kit data bulk insert -o Account -f ./path/to/Account.csv -m ./path/to/mapping.json

  %s MyObject__c records with convert.js:

    $ sf kit data bulk insert -o MyObject__c -f ./path/to/MyObject__c.csv -c ./path/to/convert.js -w 10
```

_See code: [src/commands/kit/data/bulk/insert.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/data/bulk/insert.ts)_

## `sf kit data bulk query`

Bulk query records.

```
USAGE
  $ sf kit data bulk query -o <value> [--json] [--flags-dir <value>] [-q <value>] [--query-file <value>] [-f <value>]
    [--object-field-label] [--field-label-mapping <value>] [--all] [-w <value>] [--api-version <value>]

FLAGS
  -f, --csv-file=<value>             [default: standard output] Output csv file
  -o, --target-org=<value>           (required) Username or alias of the target org. Not required if the `target-org`
                                     configuration variable is already set.
  -q, --query=<value>                SOQL query to export
  -w, --wait=<value>                 [default: 5] The number of minutes to wait for the command to complete before
                                     displaying the results
      --all                          include deleted or archived records
      --api-version=<value>          Override the api version used for api requests made by this command
      --field-label-mapping=<value>  JSON file that maps field API names to output field names
      --object-field-label           Output field names with object field labels
      --query-file=<value>           SOQL query file to export

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  Query Account records and save to specified path:

    $ sf kit data bulk query -q "SELECT Id, Name FROM Account" -f ./path/to/Account.csv

  Query Account records from SOQL file:

    $ sf kit data bulk query --query-file ./path/to/Account.soql -f ./path/to/Account.csv

  Query Account records with object field labels:

    $ sf kit data bulk query -q "SELECT Id, Name FROM Account" --object-field-label

  Query Account records with custom field label mapping:

    $ sf kit data bulk query -q "SELECT Id, Name FROM Account" --field-label-mapping \
      ./path/to/field-label-mapping.json
```

_See code: [src/commands/kit/data/bulk/query.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/data/bulk/query.ts)_

## `sf kit data bulk update`

For information about CSV file formats, see [Prepare CSV Files](https://developer.salesforce.com/docs/atlas.en-us.api_asynch.meta/api_asynch/datafiles_csv_preparing.htm) in the Bulk API Developer Guide.

```
USAGE
  $ sf kit data bulk update -s <value> -f <value> -o <value> [-r <value>] [-e <value>] [-d <value>] [-q <value>]
    [--skip-lines <value>] [--trim] [-m <value>] [-c <value>] [--set-null] [--convert-only] [--concurrency-mode
    Serial|Parallel] [--assignment-rule-id <value>] [--batch-size <value>] [-w <value>] [--api-version <value>]

FLAGS
  -c, --converter=<value>           The path of the script to convert CSV rows
  -d, --delimiter=<value>           [default: ,] The input CSV file delimiter
  -e, --encoding=<value>            [default: utf8] The input CSV file encoding
  -f, --csv-file=<value>            (required) The CSV file path that defines the records to update
  -m, --mapping=<value>             The path of the JSON file that defines CSV column mappings
  -o, --target-org=<value>          (required) Username or alias of the target org. Not required if the `target-org`
                                    configuration variable is already set.
  -q, --quote=<value>               [default: "] The input CSV file quote character
  -r, --result-file=<value>         The CSV file path for writing the update results
  -s, --sobject=<value>             (required) The SObject name to update
  -w, --wait=<value>                The number of minutes to wait for the command to complete before displaying the
                                    results
      --api-version=<value>         Override the api version used for api requests made by this command
      --assignment-rule-id=<value>  The ID of a specific assignment rule to run for a case or a lead
      --batch-size=<value>          [default: 10000] The batch size of the job
      --concurrency-mode=<option>   [default: Parallel] The concurrency mode (Parallel or Serial) for the job
                                    <options: Serial|Parallel>
      --convert-only                Output converted.csv file and skip update for debugging
      --set-null                    Set blank values as null values during update operations (default: empty field
                                    values are ignored)
      --skip-lines=<value>          The number of lines to skip
      --trim                        Trim all white space from columns

DESCRIPTION
  For information about CSV file formats, see [Prepare CSV
  Files](https://developer.salesforce.com/docs/atlas.en-us.api_asynch.meta/api_asynch/datafiles_csv_preparing.htm) in
  the Bulk API Developer Guide.

  When waiting for results, command output and JSON include the first 100 failed records. Use --result-file to save
  every result row. A converter finish hook processes all input rows in memory.

EXAMPLES
  Update Account records with mapping.json:

    $ sf kit data bulk update -o Account -f ./path/to/Account.csv -m ./path/to/mapping.json

  %s MyObject__c records with convert.js:

    $ sf kit data bulk update -o MyObject__c -f ./path/to/MyObject__c.csv -c ./path/to/convert.js -w 10
```

_See code: [src/commands/kit/data/bulk/update.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/data/bulk/update.ts)_

## `sf kit data bulk upsert`

For information about CSV file formats, see [Prepare CSV Files](https://developer.salesforce.com/docs/atlas.en-us.api_asynch.meta/api_asynch/datafiles_csv_preparing.htm) in the Bulk API Developer Guide.

```
USAGE
  $ sf kit data bulk upsert -s <value> -f <value> -o <value> -i <value> [-r <value>] [-e <value>] [-d <value>] [-q
    <value>] [--skip-lines <value>] [--trim] [-m <value>] [-c <value>] [--set-null] [--convert-only] [--concurrency-mode
    Serial|Parallel] [--assignment-rule-id <value>] [--batch-size <value>] [-w <value>] [--api-version <value>]

FLAGS
  -c, --converter=<value>           The path of the script to convert CSV rows
  -d, --delimiter=<value>           [default: ,] The input CSV file delimiter
  -e, --encoding=<value>            [default: utf8] The input CSV file encoding
  -f, --csv-file=<value>            (required) The CSV file path that defines the records to upsert
  -i, --external-id=<value>         (required) [default: Id] The column name of the external ID
  -m, --mapping=<value>             The path of the JSON file that defines CSV column mappings
  -o, --target-org=<value>          (required) Username or alias of the target org. Not required if the `target-org`
                                    configuration variable is already set.
  -q, --quote=<value>               [default: "] The input CSV file quote character
  -r, --result-file=<value>         The CSV file path for writing the upsert results
  -s, --sobject=<value>             (required) The SObject name to upsert
  -w, --wait=<value>                The number of minutes to wait for the command to complete before displaying the
                                    results
      --api-version=<value>         Override the api version used for api requests made by this command
      --assignment-rule-id=<value>  The ID of a specific assignment rule to run for a case or a lead
      --batch-size=<value>          [default: 10000] The batch size of the job
      --concurrency-mode=<option>   [default: Parallel] The concurrency mode (Parallel or Serial) for the job
                                    <options: Serial|Parallel>
      --convert-only                Output converted.csv file and skip upsert for debugging
      --set-null                    Set blank values as null values during upsert operations (default: empty field
                                    values are ignored)
      --skip-lines=<value>          The number of lines to skip
      --trim                        Trim all white space from columns

DESCRIPTION
  For information about CSV file formats, see [Prepare CSV
  Files](https://developer.salesforce.com/docs/atlas.en-us.api_asynch.meta/api_asynch/datafiles_csv_preparing.htm) in
  the Bulk API Developer Guide.

  When waiting for results, command output and JSON include the first 100 failed records. Use --result-file to save
  every result row. A converter finish hook processes all input rows in memory.

EXAMPLES
  Upsert Account records with mapping.json:

    $ sf kit data bulk upsert -o Account -f ./path/to/Account.csv -m ./path/to/mapping.json

  Upsert MyObject__c with convert.js and external ID

    $ sf kit data bulk upsert -o MyObject__c -f ./path/to/MyObject__c.csv -c ./path/to/convert.js -i MyExternalId__c \
      -w 10
```

_See code: [src/commands/kit/data/bulk/upsert.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/data/bulk/upsert.ts)_

## `sf kit data csv convert`

Convert CSV data using column mapping file or Node.js script.

```
USAGE
  $ sf kit data csv convert [--json] [--flags-dir <value>] [-i <value>] [-f <value>] [-e <value>] [-d <value>] [-q
    <value>] [--skip-lines <value>] [--trim] [-m <value>] [-c <value>] [-o <value>] [--api-version <value>]

FLAGS
  -c, --converter=<value>    The path of the script to convert CSV rows
  -d, --delimiter=<value>    [default: ,] The input CSV file delimiter
  -e, --encoding=<value>     [default: utf8] The input CSV file encoding
  -f, --output=<value>       [default: standard output] The path of the output CSV file
  -i, --input=<value>        [default: standard input] The path of the input CSV file
  -m, --mapping=<value>      The path of the JSON file that defines CSV column mappings
  -o, --target-org=<value>   Username or alias of the target org.
  -q, --quote=<value>        [default: "] The input CSV file quote character
      --api-version=<value>  Override the api version used for api requests made by this command
      --skip-lines=<value>   The number of lines to skip
      --trim                 Trim all white space from columns

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  Convert csv file using mapping file and output to standard output:

    $ sf kit data csv convert -i ./path/to/input.csv -m ./path/to/mapping.json

  Convert csv file using script and output to specified path:

    $ sf kit data csv convert -i ./path/to/input.csv -f ./path/to/output.csv -c ./path/to/convert.js
```

_See code: [src/commands/kit/data/csv/convert.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/data/csv/convert.ts)_

## `sf kit flow deactivate`

Deactivate Flow definitions

```
USAGE
  $ sf kit flow deactivate -n <value>... -o <value> [--json] [--flags-dir <value>] [--api-version <value>]

FLAGS
  -n, --name=<value>...      (required) Flow API name. Specify the flag multiple times to deactivate multiple Flows.
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
      --api-version=<value>  Override the api version used for api requests made by this command

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  $ sf kit flow deactivate --target-org my-org --name Flow1 --name Flow2
```

_See code: [src/commands/kit/flow/deactivate.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/flow/deactivate.ts)_

## `sf kit flow delete`

Delete Flow versions and their related Flow Interviews

```
USAGE
  $ sf kit flow delete -n <value>... -o <value> [--json] [--flags-dir <value>] [--api-version <value>]
    [--keep-latest-version | --inactive-versions]

FLAGS
  -n, --name=<value>...      (required) Flow API name. Specify the flag multiple times to delete multiple Flows.
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
      --api-version=<value>  Override the api version used for api requests made by this command
      --inactive-versions    Delete only inactive Flow versions and keep the active version.
      --keep-latest-version  Keep the latest Flow version even when it is inactive.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  $ sf kit flow delete --target-org my-org --name Flow1 --name Flow2

  $ sf kit flow delete --target-org my-org --keep-latest-version --name Flow1 --name Flow2

  $ sf kit flow delete --target-org my-org --inactive-versions --name Flow1 --name Flow2
```

_See code: [src/commands/kit/flow/delete.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/flow/delete.ts)_

## `sf kit flow generate`

Generate a minimal draft Flow metadata file

```
USAGE
  $ sf kit flow generate -n <value> -t <value> [--json] [--flags-dir <value>] [-l <value>] [--api-version <value>] [-d
    <value>] [--force]

FLAGS
  -d, --output-dir=<value>    [default: .] Directory in which the Flow metadata file is generated.
  -l, --label=<value>         Flow label. Defaults to the Flow API name.
  -n, --name=<value>          (required) Flow API name.
  -t, --process-type=<value>  (required) Flow processType value.
      --api-version=<value>   Metadata API version. Defaults to the current API version.
      --force                 Overwrite the Flow metadata file if it already exists.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  $ sf kit flow generate --name Test --label Test --process-type Flow --api-version 67.0 --output-dir output/flows
```

_See code: [src/commands/kit/flow/generate.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/flow/generate.ts)_

## `sf kit graphql editor`

Open the GraphQL Editor in a browser

```
USAGE
  $ sf kit graphql editor -o <value> [--json] [--flags-dir <value>] [-b chrome|firefox|edge] [-p <value>] [--api-version
    <value>] [--schema-file <value> | --no-introspection]

FLAGS
  -b, --browser=<option>     browser to use
                             <options: chrome|firefox|edge>
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
  -p, --port=<value>         [default: 3000] local server port number
      --api-version=<value>  Override the api version used for api requests made by this command
      --no-introspection     Skip automatic schema loading at startup
      --schema-file=<value>  Load GraphQL introspection JSON from a local file

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Open the GraphQL Editor in a browser

  It can interact with Salesforce GraphQL API using [GraphiQL](https://github.com/graphql/graphiql)

EXAMPLES
  $ sf kit graphql editor

  $ sf kit graphql editor --port 8080

  $ sf kit graphql editor --no-introspection

  $ sf kit graphql editor --schema-file schema.json
```

_See code: [src/commands/kit/graphql/editor.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/graphql/editor.ts)_

## `sf kit graphql schema`

Download the Salesforce GraphQL schema to a file

```
USAGE
  $ sf kit graphql schema -o <value> -f <value> [--json] [--flags-dir <value>] [--api-version <value>]

FLAGS
  -f, --output-file=<value>  (required) Path to the schema JSON file
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
      --api-version=<value>  Override the api version used for api requests made by this command

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Download the Salesforce GraphQL schema to a file

  Save the introspection response as JSON for use with `kit graphql editor --schema-file`. The output file is
  overwritten if it already exists.

EXAMPLES
  $ sf kit graphql schema --target-org my-org --output-file schema.json
```

_See code: [src/commands/kit/graphql/schema.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/graphql/schema.ts)_

## `sf kit layout assignments deploy`

Deploy page layout assignments from JSON file.

```
USAGE
  $ sf kit layout assignments deploy -f <value> -o <value> [--json] [--flags-dir <value>] [--api-version <value>]

FLAGS
  -f, --file=<value>         (required) [default: config/layout-assignments.json] Input file path of page layout
                             assignment settings.
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
      --api-version=<value>  Override the api version used for api requests made by this command

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  Deploy from the default file path to the default org:

    $ sf kit layout assignments deploy

  Deploy from the specified file to the default org:

    $ sf kit layout assignments deploy -f config/layout-assignments.scratch.json

  Deploy from the specified file to the specified org:

    $ sf kit layout assignments deploy -o me@my.org -f config/layout-assignments.sandbox.json
```

_See code: [src/commands/kit/layout/assignments/deploy.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/layout/assignments/deploy.ts)_

## `sf kit layout assignments retrieve`

Retrieve page layout assignments and save to JSON file.

```
USAGE
  $ sf kit layout assignments retrieve -f <value> -o <value> [--json] [--flags-dir <value>] [-p <value>...] [-s <value>...] [--merge]
    [--api-version <value>]

FLAGS
  -f, --file=<value>         (required) [default: config/layout-assignments.json] Output file path of page layout
                             assignment settings.
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
  -p, --profile=<value>...   [default: all profiles] Profile names to retrieve
  -s, --sobject=<value>...   [default: sobjects which have multiple layouts] SObject names to retrieve
      --api-version=<value>  Override the api version used for api requests made by this command
      --merge                Merge retrieved configurations with existing file.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  Retrieve page layout assignments from the default org and save to the default path:

    $ sf kit layout assignments retrieve

  Retrieve Admin profile's Account and Contact page layout assignments and save to the specified path:

    $ sf kit layout assignments retrieve -p Admin -s Account -s Contact -f config/layout-assignments.scratch.json

  Retrieve page layout assignments from the specified org and save to the specified path:

    $ sf kit layout assignments retrieve -o me@my.org -f config/layout-assignments.sandbox.json
```

_See code: [src/commands/kit/layout/assignments/retrieve.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/layout/assignments/retrieve.ts)_

## `sf kit metadata dependencies`

Analyze metadata dependencies

```
USAGE
  $ sf kit metadata dependencies -o <value> [--json] [--flags-dir <value>] [-b chrome|firefox|edge] [-p <value>] [--api-version
    <value>]

FLAGS
  -b, --browser=<option>     browser to use
                             <options: chrome|firefox|edge>
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
  -p, --port=<value>         [default: 3000] local server port number
      --api-version=<value>  Override the api version used for api requests made by this command

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  $ sf kit metadata dependencies
```

_See code: [src/commands/kit/metadata/dependencies.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/metadata/dependencies.ts)_

## `sf kit object fields describe`

Describe sobject fields information.

```
USAGE
  $ sf kit object fields describe -s <value> -o <value> [--json] [--flags-dir <value>] [-f <value>] [--api-version
  <value>]

FLAGS
  -f, --file=<value>         Output csv file path
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
  -s, --sobject=<value>      (required) SObject name to describe
      --api-version=<value>  Override the api version used for api requests made by this command

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  Describe Account fields of the default org and save to csv file:

    $ sf kit object fields describe -s Account -f path/to/account_fields.csv

  Output CustomObject__c fields of the specified org as JSON format:

    $ sf kit object fields describe -o me@my.org -s CustomObject__c --json
```

_See code: [src/commands/kit/object/fields/describe.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/object/fields/describe.ts)_

## `sf kit object fields setup`

Upsert and delete sobject fields from a CSV file.

```
USAGE
  $ sf kit object fields setup -s <value> -f <value> -o <value> [--json] [--flags-dir <value>] [--delete] [--force]
    [--api-version <value>]

FLAGS
  -f, --file=<value>         (required) Input csv file path
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
  -s, --sobject=<value>      (required) SObject name to setup
      --api-version=<value>  Override the api version used for api requests made by this command
      --delete               Delete fields that are not in the csv file
      --force                Do not confirm when deleting

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  Upsert Account fields to the default org:

    $ sf kit object fields setup -s Account -f path/to/account_fields.csv

  Upsert and delete CustomObject__c fields to the specified org:

    $ sf kit object fields setup -o me@my.org -s CustomObject__c -f path/to/custom_object_fields.csv --delete
```

_See code: [src/commands/kit/object/fields/setup.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/object/fields/setup.ts)_

## `sf kit script`

Execute Node.js scripts in SfCommand context.

```
USAGE
  $ sf kit script [--json] [--flags-dir <value>] [-f <value>] [-o <value>] [--api-version <value>]

FLAGS
  -f, --file=<value>         The path of the Node.js script file to execute.
  -o, --target-org=<value>   Username or alias of the target org.
      --api-version=<value>  Override the api version used for api requests made by this command

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Execute Node.js scripts in SfCommand context.

  Available variables in Node.js scripts

  - argv: Parsed command line arguments after the file option
  - conn: jsforce Connection
  - context: SfCommand

ALIASES
  $ sf kit script

EXAMPLES
  Execute from js file:

    $ sf kit script -f ./path/to/script.js

  Execute from js file with arguments:

    $ sf kit script -f ./path/to/script.js -- --opt1 val1 --opt2 val2 arg1 arg2

  Execute in REPL mode:

    $ sf kit script -o target-org

  query a account from org in REPL
  > await conn.query('SELECT Id, Name FROM Account LIMIT 1')
```

## `sf kit script execute`

Execute Node.js scripts in SfCommand context.

```
USAGE
  $ sf kit script execute [--json] [--flags-dir <value>] [-f <value>] [-o <value>] [--api-version <value>]

FLAGS
  -f, --file=<value>         The path of the Node.js script file to execute.
  -o, --target-org=<value>   Username or alias of the target org.
      --api-version=<value>  Override the api version used for api requests made by this command

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Execute Node.js scripts in SfCommand context.

  Available variables in Node.js scripts

  - argv: Parsed command line arguments after the file option
  - conn: jsforce Connection
  - context: SfCommand

ALIASES
  $ sf kit script

EXAMPLES
  Execute from js file:

    $ sf kit script execute -f ./path/to/script.js

  Execute from js file with arguments:

    $ sf kit script execute -f ./path/to/script.js -- --opt1 val1 --opt2 val2 arg1 arg2

  Execute in REPL mode:

    $ sf kit script execute -o target-org

  query a account from org in REPL
  > await conn.query('SELECT Id, Name FROM Account LIMIT 1')
```

_See code: [src/commands/kit/script/execute.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/script/execute.ts)_

## `sf kit source delta`

Generate a Git delta deployment with field type change detection and optional reference edits

```
USAGE
  $ sf kit source delta -f <value> [--json] [--flags-dir <value>] [-d <value>] [--force] [--verbose] [-o <value>]
    [--api-version <value>]

FLAGS
  -d, --output-dir=<value>   [default: output] Directory in which deploy and preDeploy artifacts are generated.
  -f, --from=<value>         (required) Git revision from which the diff is generated.
  -o, --target-org=<value>   Username or alias of the target org.
      --api-version=<value>  Override the api version used for api requests made by this command
      --force                Delete and recreate the output directory if it already exists.
      --verbose              Output Tooling API query criteria and results used to resolve CustomFields.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  $ sf kit source delta --from origin/main --target-org my-org

  $ sf kit source delta --from HEAD~1 --target-org my-org
```

_See code: [src/commands/kit/source/delta.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/source/delta.ts)_

## `sf kit source diff`

Compare metadata at a Git revision with metadata retrieved from an org

```
USAGE
  $ sf kit source diff -o <value> [--json] [--flags-dir <value>] [-b <value>] [-x <value>] [-d <value>...]
    [--ignore-element <value>...] [--worktree-dir <value>] [--api-version <value>]

FLAGS
  -b, --base=<value>               [default: HEAD] Git revision used as the comparison base.
  -d, --source-dir=<value>...      Source directory at the base revision to retrieve and compare. May be specified
                                   multiple times.
  -o, --target-org=<value>         (required) Username or alias of the target org. Not required if the `target-org`
                                   configuration variable is already set.
  -x, --manifest=<value>           Manifest that specifies metadata to retrieve and compare.
      --api-version=<value>        Override the api version used for api requests made by this command
      --ignore-element=<value>...  Metadata type and XML element to ignore during comparison, in MetadataType:element
                                   format. May be specified multiple times.
      --worktree-dir=<value>       Directory for the detached Git worktree. A temporary directory is used when omitted.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  $ sf kit source diff --target-org my-org --manifest output/deploy/package.xml

  $ sf kit source diff --base origin/main --target-org my-org --source-dir force-app/main/default/objects/Account --ignore-element CustomObject:enableFeeds
```

_See code: [src/commands/kit/source/diff.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/source/diff.ts)_

## `sf kit source edit-references`

Add explicitly selected field-reference edits to an existing source delta

```
USAGE
  $ sf kit source edit-references -f <value> --field <value>... -p <value>... [--json] [--flags-dir <value>] [-o <value>] [-d
    <value>] [--force]

FLAGS
  -d, --output-dir=<value>  [default: output] Existing source delta output directory to update.
  -f, --from=<value>        (required) Git revision used when the selected source does not already exist in preDeploy.
  -o, --target-org=<value>  Org alias or username written to the regenerated deployment instructions. No org connection
                            is made.
  -p, --path=<value>...     (required) Repository-relative metadata path to edit. Existing preDeploy content is edited
                            cumulatively. May be specified multiple times.
      --field=<value>...    (required) CustomField API name whose references are removed. May be specified multiple
                            times.
      --force               Ignore existing preDeploy source and regenerate selected files from the Git revision or
                            working tree.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

EXAMPLES
  $ sf kit source edit-references --from origin/main --field Account.Value__c --path force-app/main/default/flexipages/Account_Record_Page.flexipage-meta.xml --target-org production

  $ sf kit source edit-references --from HEAD~1 --field Account.Value__c --path force-app/main/default/classes/UsesValue.cls --force
```

_See code: [src/commands/kit/source/edit-references.ts](https://github.com/Kitalive-Inc/sfdx-plugin/blob/v1.2.0/src/commands/kit/source/edit-references.ts)_
<!-- commandsstop -->
