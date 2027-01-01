//! The encryption between two apps: TLS 1.3 only, and both sides prove their key.
//!
//! There are no certificates. Each side shows its bare public key (RFC 7250), and the key is
//! the identity. Nothing is sent early, and no session is taken up again: that would skip the
//! question whether this computer may still connect.

use std::sync::Arc;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::{AlwaysResolvesClientRawPublicKeys, Resumption};
use rustls::crypto::{ring::default_provider, verify_tls13_signature_with_raw_key, CryptoProvider};
use rustls::pki_types::{CertificateDer, ServerName, SubjectPublicKeyInfoDer, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::server::{AlwaysResolvesServerRawPublicKeys, NoServerSessionStorage};
use rustls::{
    AlertDescription, CertificateError, ClientConfig, ConnectionCommon, DigitallySignedStruct, DistinguishedName, Error, PeerMisbehaved, ServerConfig,
    SignatureScheme,
};

use super::keys::{Fingerprint, Identity};
use super::Fault;

/// What a connection is for. The number is the version: both sides speak the same one or
/// there is no connection, so it can't be talked down.
pub const LIBRARY: &[u8] = b"openbook-direct/1";
pub const PAIRING: &[u8] = b"openbook-direct-pairing/1";

/// Start of an Ed25519 public key (RFC 8410). No other kind is taken.
const ED25519_KEY: [u8; 12] = [0x30, 0x2a, 0x30, 5, 6, 3, 0x2b, 0x65, 0x70, 3, 0x21, 0];

/// Checks that the other side holds the key it shows, and if `expected` is set, that it is
/// that one. Without it the caller has to look at [`peer`] before it trusts anything.
#[derive(Debug)]
struct Proof {
    provider: CryptoProvider,
    expected: Option<Fingerprint>,
}

impl Proof {
    fn new(expected: Option<Fingerprint>) -> Arc<Self> {
        Arc::new(Self { provider: default_provider(), expected })
    }

    fn check_key(&self, key: &CertificateDer<'_>, more: &[CertificateDer<'_>]) -> Result<(), Error> {
        if key.len() != 44 || !key.starts_with(&ED25519_KEY) || !more.is_empty() {
            return Err(CertificateError::BadEncoding.into());
        }
        match &self.expected {
            Some(expected) if *expected != Fingerprint::of(key) => Err(CertificateError::ApplicationVerificationFailure.into()),
            _ => Ok(()),
        }
    }

    fn check_signature(&self, message: &[u8], key: &CertificateDer<'_>, signed: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        let key = SubjectPublicKeyInfoDer::from(key.as_ref());
        verify_tls13_signature_with_raw_key(message, &key, signed, &self.provider.signature_verification_algorithms)
    }
}

const ONLY_TLS13: Error = Error::PeerMisbehaved(PeerMisbehaved::SignedHandshakeWithUnadvertisedSigScheme);

impl ServerCertVerifier for Proof {
    fn verify_server_cert(&self, key: &CertificateDer<'_>, more: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, Error> {
        self.check_key(key, more).map(|()| ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        Err(ONLY_TLS13)
    }

    fn verify_tls13_signature(&self, message: &[u8], key: &CertificateDer<'_>, signed: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        self.check_signature(message, key, signed)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![SignatureScheme::ED25519]
    }

    fn requires_raw_public_keys(&self) -> bool {
        true
    }
}

impl ClientCertVerifier for Proof {
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }

    fn verify_client_cert(&self, key: &CertificateDer<'_>, more: &[CertificateDer<'_>], _: UnixTime) -> Result<ClientCertVerified, Error> {
        self.check_key(key, more).map(|()| ClientCertVerified::assertion())
    }

    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        Err(ONLY_TLS13)
    }

    fn verify_tls13_signature(&self, message: &[u8], key: &CertificateDer<'_>, signed: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        self.check_signature(message, key, signed)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![SignatureScheme::ED25519]
    }

    fn requires_raw_public_keys(&self) -> bool {
        true
    }
}

/// For the door. It takes any key whose owner proves it: whether that computer may connect
/// is for the library to say, before anything else is read.
pub fn server(identity: &Identity) -> Result<Arc<ServerConfig>, Error> {
    let mut config = ServerConfig::builder_with_provider(Arc::new(default_provider()))
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .with_client_cert_verifier(Proof::new(None))
        .with_cert_resolver(Arc::new(AlwaysResolvesServerRawPublicKeys::new(identity.certified.clone())));
    config.alpn_protocols = vec![LIBRARY.to_vec(), PAIRING.to_vec()];
    config.session_storage = Arc::new(NoServerSessionStorage {});
    config.send_tls13_tickets = 0;
    config.max_early_data_size = 0;
    Ok(Arc::new(config))
}

/// For the app that connects. With `expected`, the handshake fails before anything is sent if
/// another computer answers. `None` only while pairing, when no key is expected yet.
pub fn client(identity: &Identity, expected: Option<Fingerprint>, purpose: &[u8]) -> Result<Arc<ClientConfig>, Error> {
    let mut config = ClientConfig::builder_with_provider(Arc::new(default_provider()))
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .dangerous()
        .with_custom_certificate_verifier(Proof::new(expected))
        .with_client_cert_resolver(Arc::new(AlwaysResolvesClientRawPublicKeys::new(identity.certified.clone())));
    config.alpn_protocols = vec![purpose.to_vec()];
    config.resumption = Resumption::disabled();
    config.enable_early_data = false;
    config.enable_sni = false;
    Ok(Arc::new(config))
}

/// Who is at the other end, as proven in the handshake.
pub fn peer(keys: Option<&[CertificateDer<'_>]>) -> Option<Fingerprint> {
    match keys {
        Some([key]) => Some(Fingerprint::of(key)),
        _ => None,
    }
}

/// A value that only the two ends of this one connection have.
pub fn connection_value<T>(connection: &ConnectionCommon<T>) -> Result<[u8; 32], Error> {
    connection.export_keying_material([0; 32], b"EXPORTER-openbook-direct-pairing", None)
}

/// Why a handshake failed, as far as the person can do something about it.
pub fn fault(error: &std::io::Error) -> Fault {
    match error.get_ref().and_then(|inner| inner.downcast_ref::<Error>()) {
        Some(Error::InvalidCertificate(CertificateError::ApplicationVerificationFailure)) => Fault::OtherComputer,
        Some(Error::AlertReceived(AlertDescription::NoApplicationProtocol | AlertDescription::ProtocolVersion)) => Fault::Version,
        Some(Error::NoApplicationProtocol | Error::PeerIncompatible(_)) => Fault::Version,
        _ => Fault::Unreachable,
    }
}
