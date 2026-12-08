// Metro resolves an imported image to an asset reference that <Image source>
// accepts; TypeScript has to be told the same (the brand mark, src/ui/brand.tsx).
declare module '*.png' {
  const source: import('react-native').ImageSourcePropType;
  export default source;
}
