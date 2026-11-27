import { Platform } from "react-native";

/**
 * React Native Web renders `data:image/svg+xml` image sources; iOS and Android Image components
 * do not, so native builds draw the chart from Views instead.
 */
export const drawsSvgImages = Platform.OS === "web";
