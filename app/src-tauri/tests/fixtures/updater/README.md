Fixtures for `src/commands/updater_signature_tests.rs`.

`payload.bin.sig` is a prehashed (`ED`) minisign signature of `payload.bin`,
made by the minisign CLI with a throwaway key whose public half is
`prehashed.pub`. The secret key was deleted after signing; it is not the
release key, and nothing here can sign a Murmur update. Regenerate with:

```sh
minisign -G -W -p prehashed.pub -s /tmp/throwaway.key -f
minisign -S -s /tmp/throwaway.key -m payload.bin -x payload.bin.sig \
  -t "$(printf 'timestamp:0\tfile:payload.bin\tprehashed')" -c "signature from a throwaway test key"
rm /tmp/throwaway.key
```
