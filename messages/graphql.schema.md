# summary

Download the Salesforce GraphQL schema to a file

# description

Save the introspection response as JSON for use with `kit graphql editor --schema-file`. The output file is overwritten if it already exists.

# flags.output-file.summary

Path to the schema JSON file

# error.download

Salesforce GraphQL schema download failed (HTTP %s).

# examples

- <%= config.bin %> <%= command.id %> --target-org my-org --output-file schema.json
