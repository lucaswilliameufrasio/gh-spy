# Changelog

All notable changes to this project will be documented in this file.

## [0.3.0] - 2026-12-08

### CI / Build

- Release on merge, tag created by the workflow

### Refactor

- *(ci)* Call the shared release workflows

## [0.2.0] - 2026-12-08

### Bug Fixes

- Alinhar janela, separar reinícios e limitar o histórico
- Rodar os testes novos, fechar a janela e rotacionar o histórico
- Ler o histórico rotacionado e não arredondar a taxa
- Manter amostra periódica e não perder o rotacionado
- Decidir a rotação dentro do lock e expirar lock abandonado
- Não mostrar consumo quando as amostras vêm de hosts diferentes

### Documentation

- Como medir o consumo da conta e as limitações do número

### Features

- Medir o consumo da conta e o que nenhum comando explica
- *(cli)* Add --help

