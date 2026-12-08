import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import globals from 'globals';

export default [
    js.configs.recommended,
    {
        files: ['extension/**/*.js'],
        plugins: {
            '@stylistic': stylistic,
        },
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals: {
                ...globals.es2021,
                global: 'readonly',
                log: 'readonly',
                logError: 'readonly',
                print: 'readonly',
                console: 'readonly',
                TextEncoder: 'readonly',
                TextDecoder: 'readonly',
                setTimeout: 'readonly',
                clearTimeout: 'readonly',
                setInterval: 'readonly',
                clearInterval: 'readonly',
            },
        },
        rules: {
            'no-unused-vars': ['warn', {args: 'none'}],
            'prefer-const': 'off',
            /* the project style: "! x" */
            '@stylistic/space-unary-ops': ['warn', {words: true, nonwords: false, overrides: {'!': true}}],
            '@stylistic/indent': ['warn', 4, {SwitchCase: 1}],
            '@stylistic/semi': ['warn', 'always'],
        },
    },
];
