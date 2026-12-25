import { Image } from "expo-image";
import { useRef } from "react";
import { PixelRatio, View } from "react-native";
import { captureRef } from "react-native-view-shot";

/** Masaüstüyle aynı ölçü: fotoğraf hesapla senkronlanıyor, küçük kalmalı (~30-55 KB). */
const AVATAR_PX = 256;
const JPEG_QUALITY = 0.85;
/** Çözülen görselin ekrana çizilmesi için bir iki kare. */
const PAINT_MS = 80;

/**
 * Seçilen fotoğrafı görünmeyen 256×256 bir karede çizip JPEG'e çevirir (ayrı bir görsel
 * işleme kütüphanesi gerekmesin). `uri` varken çizilir, sonucu bir kez bildirir.
 */
export function AvatarShrink({ uri, onDone }: { uri: string; onDone: (dataUrl: string | null) => void }) {
  const box = useRef<View>(null);
  const side = AVATAR_PX / PixelRatio.get();
  const capture = async () => {
    try {
      await new Promise((r) => setTimeout(r, PAINT_MS));
      const b64 = await captureRef(box, {
        format: "jpg",
        quality: JPEG_QUALITY,
        width: AVATAR_PX,
        height: AVATAR_PX,
        result: "base64",
      });
      onDone(`data:image/jpeg;base64,${b64.replace(/\s/g, "")}`);
    } catch (e) {
      console.warn("[profil] fotoğraf küçültülemedi:", e);
      onDone(null);
    }
  };
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: -AVATAR_PX * 2, top: 0 }}>
      <View ref={box} collapsable={false} style={{ width: side, height: side, backgroundColor: "#ffffff" }}>
        <Image
          source={{ uri }}
          style={{ width: side, height: side }}
          contentFit="cover"
          onLoad={() => void capture()}
          onError={() => onDone(null)}
        />
      </View>
    </View>
  );
}
