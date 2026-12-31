import { inflateSync } from "node:zlib";

// Two 32 x 32 synthetic, decoded grayscale tiles with no manuscript content.
// On white, draw one-pixel antialiased bars from (7,4) to (20,4),
// (14,3) to (14,18) and (8,18) to (21,18) plus (18,10) to (18,16).
// JPEG Q30 and Q60 followed by Q85, then zlib for the raw test bytes.
const tiles = {
  coarse:
    "eJzlks1KAlEUx2dTUIsWRi4MciUuohYJ0aL36TGitj1BtGkbElFijRmVqWWGJihkGjERmV/jx8wd587n6V4VJme0F+gPdy6c37n3/M+5IwCAjFENqAxoIQBNBksYwKR7ReHFYUhFWPiyMkxMY2RpAB3ooK4AI9IlA/hsKp08Sxxvh+tc9r4kyd+/E8B8Z73eZfeGh1lhmNnAbnGkPpFQuI5kgpl93yFXSsfyaOCJShp6IqsNN/5wz8CNOhJr1uXQo4Y0EZoQX4pWB2ENbDJoKOZ5aNMmVB1P4gCfXTsb4dxenkxQn8S1q/UItBvixPOJ+QRY7Tl5Yer5r/rojclhh3uLNxvTRUF2ciIBTmcKH8nQEwaDs8PqbSb4cuA6Ul4vTlK88/CWb9W1FmD8iwtz7s2dnINj9jHEltn4eSR6eVceU51MlbxN35kpNSt2rCskRYEeavFjugNA9CMaJs3UDF111IcW+RNUMod+hXFX/Ev9AK+AuoI=",
  fine: "eJzlkrtKA0EUhlPZCIrXiIhWWgTBgI34Or6DlaJgbWelYOUTpIhJivWKJq4xGG8gioiIgpdsks3uzuXM76yYKBn2CTwwzOWb/58zZwYQEswDyCMEEIwTFOcKPyH0iBgLSHkCHvf1CpN6R5ODgxwC45B6QqgrSAmqtXhdUQUoF68LVmprae3kvGTfMfgtf0c3PG12DIxOJJOxmeH+nqnFK/yGz6RAda9k21ZqNb5wk09nbxXcFld+XZuRrIIHp9NHjstITxtN7Hx7uKQHCvn4YagQAYcROn1ZjB9Uw941cZMDl1IXpRHFxcv8o4DyonilOF5o/K1fG1flrnwAziLPL/XmSUiKPN8a2dUFjcxf5RIWGEx/FRD2h7ZxvFLCmymv7OwWchuz62f36aOLS/nazuf6xhLdnbHu2ORgb3LZMfRO9tjey5Wt04f9TMZWBlcSNXxCVDwnzNXI7wPqBe/htxGe68O4v3Zk4b3rWq3FfjvHM0G/raNYoD83mfX7p/EF+wq6ZA==",
};
export function ringingTile(key: keyof typeof tiles) {
  return inflateSync(Buffer.from(tiles[key], "base64"));
}
