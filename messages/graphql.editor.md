# summary

Open the GraphQL Editor in a browser

# description

It can interact with Salesforce GraphQL API using [GraphiQL](https://github.com/graphql/graphiql)

# flags.port.summary

local server port number

# flags.no-introspection.summary

Skip automatic schema loading at startup

# flags.schema-file.summary

Load GraphQL introspection JSON from a local file

# error.schema-file

Unable to read the GraphQL schema file.

# examples

- <%= config.bin %> <%= command.id %>
- <%= config.bin %> <%= command.id %> --port 8080
- <%= config.bin %> <%= command.id %> --no-introspection
- <%= config.bin %> <%= command.id %> --schema-file schema.json

