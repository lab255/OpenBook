import {useEffect, useRef} from 'react';
import {useData} from '@/data';
import {setAssetBridge, type AssetBridgeImpl} from '@/lib/assetBridge';
import {useLibraryRights} from '@/lib/rights';
import {useInstanceAnswer} from '@/lib/useCanWrite';

/**
 * Installs the asset bridge (lib/assetBridge) for the provider-less block editor,
 * wired to the current data client. Renders nothing. Mounted once at the app root
 * (alongside AiBridgeHost) so the image block's ingest can upload file bytes and
 * its view can resolve an assetId → object URL without touching React context.
 */
export function AssetBridgeHost() {
  const client = useData();
  const {ask} = useLibraryRights();
  const {info} = useInstanceAnswer(false);
  // Only what the library has said. While it can't be reached, a recording waits for it.
  const notAllowed = info !== null && !ask;
  const transcribes = !notAllowed && client.supportsTranscription !== false;
  const bridge = useRef<AssetBridgeImpl | null>(null);
  useEffect(() => {
    bridge.current = {
      putAsset: (bytes, mime, pageId) => client.putAsset(bytes, mime, pageId),
      getAsset: (id) => client.getAsset(id),
    };
    return () => {
      bridge.current = null;
      setAssetBridge(null);
    };
  }, [client]);
  // The same bridge as before: for a recording that goes on, another one is another library.
  useEffect(() => {
    if (!bridge.current) return;
    bridge.current.notAllowed = notAllowed;
    bridge.current.transcribeAsset = transcribes ? (id, pageId) => client.transcribeAsset(id, pageId) : undefined;
    setAssetBridge(bridge.current);
  }, [client, notAllowed, transcribes]);
  return null;
}

export default AssetBridgeHost;
